//! Request-reply bridge between the local dev-test HTTP server and the
//! renderer webview.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, RwLock};
use std::time::Duration;

pub const EVENT_REQUEST: &str = "bat:dev-test-request";
pub const EVENT_BRIDGE_START: &str = "bat:dev-test-bridge-start";
pub const READY_REPORT_ID: &str = "__bridge_ready__";
pub const DEFAULT_BRIDGE_TIMEOUT: Duration = Duration::from_secs(5);

pub type RequestEmitter =
    Arc<dyn Fn(&str, &serde_json::Value) -> Result<(), String> + Send + Sync>;

#[derive(Debug, Clone, PartialEq)]
pub struct BridgeReply {
    pub ok: bool,
    pub payload: serde_json::Value,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BridgeError {
    Unavailable,
    Timeout,
    EmitFailed(String),
}

pub struct DevTestBridge {
    bridge_ready: Arc<AtomicBool>,
    next_id: AtomicU64,
    pending: Mutex<HashMap<String, mpsc::Sender<BridgeReply>>>,
    emitter: RwLock<Option<RequestEmitter>>,
    default_timeout: Duration,
}

impl Default for DevTestBridge {
    fn default() -> Self {
        Self::new()
    }
}

impl DevTestBridge {
    pub fn new() -> Self {
        Self {
            bridge_ready: Arc::new(AtomicBool::new(false)),
            next_id: AtomicU64::new(0),
            pending: Mutex::new(HashMap::new()),
            emitter: RwLock::new(None),
            default_timeout: DEFAULT_BRIDGE_TIMEOUT,
        }
    }

    #[allow(dead_code)]
    pub fn with_emitter(emitter: RequestEmitter) -> Self {
        let bridge = Self::new();
        bridge.set_emitter(emitter);
        bridge
    }

    pub fn set_emitter(&self, emitter: RequestEmitter) {
        let mut guard = self.emitter.write().unwrap_or_else(|e| e.into_inner());
        *guard = Some(emitter);
    }

    pub fn bridge_ready_flag(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.bridge_ready)
    }

    pub fn is_ready(&self) -> bool {
        self.bridge_ready.load(Ordering::SeqCst)
    }

    pub fn set_ready(&self, ready: bool) {
        self.bridge_ready.store(ready, Ordering::SeqCst);
    }

    #[allow(dead_code)]
    pub fn pending_count(&self) -> usize {
        self.pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .len()
    }

    /// Processes a frontend reply delivered via `dev_test_channel_report`.
    ///
    /// Returns `true` if the report updated readiness or matched a pending
    /// request, or `false` if the request id was unknown or already resolved.
    pub fn report(&self, id: &str, ok: bool, payload: serde_json::Value) -> bool {
        if id == READY_REPORT_ID || id == "ready" {
            self.set_ready(ok);
            return true;
        }

        let sender = {
            let mut map = self.pending.lock().unwrap_or_else(|e| e.into_inner());
            map.remove(id)
        };

        if let Some(tx) = sender {
            let _ = tx.send(BridgeReply { ok, payload });
            true
        } else {
            false
        }
    }

    /// Sends a request event to the renderer and blocks until a matching reply
    /// arrives or the timeout elapses.
    pub fn send_request(
        &self,
        op: &str,
        args: serde_json::Value,
        timeout: Option<Duration>,
    ) -> Result<BridgeReply, BridgeError> {
        if !self.is_ready() {
            return Err(BridgeError::Unavailable);
        }

        let emitter = {
            let guard = self.emitter.read().unwrap_or_else(|e| e.into_inner());
            match guard.as_ref() {
                Some(emitter) => Arc::clone(emitter),
                None => return Err(BridgeError::Unavailable),
            }
        };

        let seq = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        let nonce: u32 = rand::random();
        let id = format!("dtc-{seq}-{nonce:08x}");

        let (tx, rx) = mpsc::channel();
        {
            let mut map = self.pending.lock().unwrap_or_else(|e| e.into_inner());
            map.insert(id.clone(), tx);
        }

        let event_payload = serde_json::json!({
            "id": id,
            "op": op,
            "args": args,
        });

        if let Err(err) = emitter(EVENT_REQUEST, &event_payload) {
            let mut map = self.pending.lock().unwrap_or_else(|e| e.into_inner());
            map.remove(&id);
            return Err(BridgeError::EmitFailed(err));
        }

        let wait = timeout.unwrap_or(self.default_timeout);
        match rx.recv_timeout(wait) {
            Ok(reply) => Ok(reply),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                let mut map = self.pending.lock().unwrap_or_else(|e| e.into_inner());
                map.remove(&id);
                Err(BridgeError::Timeout)
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                let mut map = self.pending.lock().unwrap_or_else(|e| e.into_inner());
                map.remove(&id);
                Err(BridgeError::Unavailable)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;
    use std::thread;

    #[test]
    fn ready_report_marks_bridge_ready() {
        let bridge = DevTestBridge::new();
        assert!(!bridge.is_ready());
        assert!(bridge.report(READY_REPORT_ID, true, serde_json::json!({ "ready": true })));
        assert!(bridge.is_ready());
    }

    #[test]
    fn send_request_succeeds_when_frontend_reports_reply() {
        let bridge = Arc::new(DevTestBridge::new());
        let bridge_for_emit = Arc::clone(&bridge);
        let captured_event = Arc::new(Mutex::new(String::new()));
        let captured_event_clone = Arc::clone(&captured_event);

        bridge.set_emitter(Arc::new(move |event, payload| {
            *captured_event_clone.lock().unwrap() = event.to_string();
            let id = payload["id"].as_str().unwrap().to_string();
            let op = payload["op"].as_str().unwrap().to_string();
            let bridge_reply = Arc::clone(&bridge_for_emit);
            thread::spawn(move || {
                bridge_reply.report(
                    &id,
                    true,
                    serde_json::json!({ "echoOp": op, "ok": true }),
                );
            });
            Ok(())
        }));
        bridge.report(READY_REPORT_ID, true, serde_json::json!({}));

        let reply = bridge
            .send_request(
                "click",
                serde_json::json!({ "target": "settings_open" }),
                Some(Duration::from_secs(1)),
            )
            .expect("bridge request should succeed");

        assert_eq!(*captured_event.lock().unwrap(), EVENT_REQUEST);
        assert!(reply.ok);
        assert_eq!(
            reply.payload,
            serde_json::json!({ "echoOp": "click", "ok": true })
        );
        assert_eq!(bridge.pending_count(), 0);
    }

    #[test]
    fn send_request_returns_unavailable_when_not_ready() {
        let bridge = DevTestBridge::with_emitter(Arc::new(|_, _| Ok(())));
        let err = bridge
            .send_request(
                "query",
                serde_json::json!({ "selector": "#app" }),
                Some(Duration::from_millis(100)),
            )
            .unwrap_err();
        assert_eq!(err, BridgeError::Unavailable);
    }

    #[test]
    fn send_request_times_out_and_cleans_up_pending_entry() {
        let bridge = DevTestBridge::with_emitter(Arc::new(|_, _| Ok(())));
        bridge.set_ready(true);

        let err = bridge
            .send_request(
                "query",
                serde_json::json!({ "selector": "#never-replies" }),
                Some(Duration::from_millis(80)),
            )
            .unwrap_err();
        assert_eq!(err, BridgeError::Timeout);
        assert_eq!(bridge.pending_count(), 0);
    }

    #[test]
    fn duplicate_and_unknown_request_ids_are_safely_ignored() {
        let bridge = Arc::new(DevTestBridge::new());
        let first_id = Arc::new(Mutex::new(Option::<String>::None));
        let first_id_clone = Arc::clone(&first_id);

        bridge.set_emitter(Arc::new(move |_, payload| {
            *first_id_clone.lock().unwrap() = payload["id"].as_str().map(str::to_string);
            Ok(())
        }));
        bridge.set_ready(true);

        // Unknown id must be ignored without panicking
        assert!(!bridge.report("unknown-req-id", true, serde_json::json!({ "x": 1 })));

        let bridge_req = Arc::clone(&bridge);
        let handle = thread::spawn(move || {
            bridge_req.send_request(
                "click",
                serde_json::json!({ "target": "claude-send" }),
                Some(Duration::from_secs(2)),
            )
        });

        let wait_start = std::time::Instant::now();
        let id = loop {
            if let Some(id) = first_id.lock().unwrap().clone() {
                break id;
            }
            assert!(
                wait_start.elapsed() < Duration::from_millis(500),
                "timed out waiting for bridge to emit request"
            );
            thread::sleep(Duration::from_millis(5));
        };

        // Unknown id while a request is pending must not disturb the pending request
        assert!(!bridge.report("other-unknown-id", true, serde_json::json!({ "wrong": true })));

        // First report resolves the pending request
        assert!(bridge.report(&id, true, serde_json::json!({ "ok": true, "seq": 1 })));
        // Duplicate report for the same id is safely ignored
        assert!(!bridge.report(&id, true, serde_json::json!({ "ok": true, "seq": 2 })));

        let reply = handle.join().unwrap().expect("pending request should succeed");
        assert_eq!(reply.payload, serde_json::json!({ "ok": true, "seq": 1 }));
        assert_eq!(bridge.pending_count(), 0);
    }

    #[test]
    fn concurrent_requests_do_not_cross_talk() {
        let bridge = Arc::new(DevTestBridge::new());
        let captured = Arc::new(Mutex::new(Vec::<(String, String)>::new()));
        let captured_clone = Arc::clone(&captured);

        bridge.set_emitter(Arc::new(move |_, payload| {
            let id = payload["id"].as_str().unwrap().to_string();
            let target = payload["args"]["target"].as_str().unwrap().to_string();
            captured_clone.lock().unwrap().push((id, target));
            Ok(())
        }));
        bridge.set_ready(true);

        let b1 = Arc::clone(&bridge);
        let t1 = thread::spawn(move || {
            b1.send_request(
                "click",
                serde_json::json!({ "target": "target-alpha" }),
                Some(Duration::from_secs(2)),
            )
        });

        let b2 = Arc::clone(&bridge);
        let t2 = thread::spawn(move || {
            b2.send_request(
                "click",
                serde_json::json!({ "target": "target-beta" }),
                Some(Duration::from_secs(2)),
            )
        });

        // Wait until both requests are in flight
        let wait_start = std::time::Instant::now();
        let pairs = loop {
            let guard = captured.lock().unwrap();
            if guard.len() == 2 {
                break guard.clone();
            }
            drop(guard);
            assert!(
                wait_start.elapsed() < Duration::from_millis(500),
                "timed out waiting for two concurrent bridge requests to emit"
            );
            thread::sleep(Duration::from_millis(5));
        };

        assert_ne!(pairs[0].0, pairs[1].0, "request ids must be distinct");

        // Reply in reverse order to ensure matching is strictly by request_id
        for (id, target) in pairs.into_iter().rev() {
            assert!(bridge.report(
                &id,
                true,
                serde_json::json!({ "ok": true, "target": target })
            ));
        }

        let r1 = t1.join().unwrap().expect("req 1 should succeed");
        let r2 = t2.join().unwrap().expect("req 2 should succeed");

        assert_eq!(r1.payload["target"], serde_json::json!("target-alpha"));
        assert_eq!(r2.payload["target"], serde_json::json!("target-beta"));
        assert_eq!(bridge.pending_count(), 0);
    }
}
