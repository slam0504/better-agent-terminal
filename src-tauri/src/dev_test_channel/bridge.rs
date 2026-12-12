//! Request-reply bridge between the local dev-test HTTP server and the
//! renderer webview.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, RwLock};
use std::time::Duration;

pub const EVENT_REQUEST: &str = "bat:dev-test-request";
pub const EVENT_BRIDGE_START: &str = "bat:dev-test-bridge-start";
pub const READY_REPORT_ID: &str = "__bridge_ready__";
pub const DEFAULT_BRIDGE_TIMEOUT: Duration = Duration::from_secs(5);

pub type RequestEmitter =
    Arc<dyn Fn(&str, serde_json::Value) -> Result<(), String> + Send + Sync>;

#[derive(Debug, Clone, PartialEq)]
pub struct BridgeReply {
    pub ok: bool,
    pub payload: serde_json::Value,
}

#[allow(dead_code)]
pub type BridgeResponse = BridgeReply;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BridgeError {
    Unavailable,
    NotReady,
    Timeout,
    EmitFailed(String),
}

struct PendingRequest {
    expected_window_label: String,
    tx: mpsc::Sender<Result<BridgeReply, BridgeError>>,
}

pub struct DevTestBridge {
    ready_windows: RwLock<HashSet<String>>,
    main_ready: Arc<AtomicBool>,
    next_id: AtomicU64,
    pending: Mutex<HashMap<String, PendingRequest>>,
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
            ready_windows: RwLock::new(HashSet::new()),
            main_ready: Arc::new(AtomicBool::new(false)),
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
        Arc::clone(&self.main_ready)
    }

    pub fn is_window_ready(&self, label: &str) -> bool {
        self.ready_windows
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .contains(label)
    }

    pub fn is_ready(&self) -> bool {
        self.is_window_ready("main")
    }

    pub fn mark_ready(&self, label: &str) {
        let mut guard = self
            .ready_windows
            .write()
            .unwrap_or_else(|e| e.into_inner());
        guard.insert(label.to_string());
        if label == "main" {
            self.main_ready.store(true, Ordering::SeqCst);
        }
    }

    pub fn set_ready(&self, ready: bool) {
        if ready {
            self.mark_ready("main");
        } else {
            let mut guard = self
                .ready_windows
                .write()
                .unwrap_or_else(|e| e.into_inner());
            guard.remove("main");
            self.main_ready.store(false, Ordering::SeqCst);
        }
    }

    fn clear_window_and_fail_pending(&self, label: &str) {
        {
            let mut guard = self
                .ready_windows
                .write()
                .unwrap_or_else(|e| e.into_inner());
            guard.remove(label);
            if label == "main" {
                self.main_ready.store(false, Ordering::SeqCst);
            }
        }

        let senders: Vec<_> = {
            let mut map = self.pending.lock().unwrap_or_else(|e| e.into_inner());
            let matching_ids: Vec<String> = map
                .iter()
                .filter(|(_, entry)| entry.expected_window_label == label)
                .map(|(id, _)| id.clone())
                .collect();
            matching_ids
                .into_iter()
                .filter_map(|id| map.remove(&id).map(|entry| entry.tx))
                .collect()
        };

        for tx in senders {
            let _ = tx.send(Err(BridgeError::Unavailable));
        }
    }

    pub fn mark_window_closed(&self, label: &str) {
        self.clear_window_and_fail_pending(label);
    }

    pub fn mark_window_reloading(&self, label: &str) {
        self.clear_window_and_fail_pending(label);
    }

    #[allow(dead_code)]
    pub fn pending_count(&self) -> usize {
        self.pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .len()
    }

    /// Completes a pending request only if `source_label` matches the
    /// `expected_window_label` recorded when the request was dispatched.
    pub fn complete_request(
        &self,
        id: &str,
        source_label: &str,
        response: BridgeResponse,
    ) -> bool {
        let sender = {
            let mut map = self.pending.lock().unwrap_or_else(|e| e.into_inner());
            match map.get(id) {
                Some(entry) if entry.expected_window_label == source_label => {
                    map.remove(id).map(|entry| entry.tx)
                }
                Some(_) | None => return false,
            }
        };

        if let Some(tx) = sender {
            let _ = tx.send(Ok(response));
            true
        } else {
            false
        }
    }

    /// Processes a frontend reply delivered from a specific window label.
    ///
    /// Returns `true` if the report updated readiness or matched a pending
    /// request for that window, or `false` if the request id was unknown,
    /// already resolved, or originated from a different window.
    pub fn report_from_window(
        &self,
        source_label: &str,
        id: &str,
        ok: bool,
        payload: serde_json::Value,
    ) -> bool {
        if id == READY_REPORT_ID || id == "ready" {
            if ok {
                self.mark_ready(source_label);
            } else {
                let mut guard = self
                    .ready_windows
                    .write()
                    .unwrap_or_else(|e| e.into_inner());
                guard.remove(source_label);
                if source_label == "main" {
                    self.main_ready.store(false, Ordering::SeqCst);
                }
            }
            return true;
        }

        self.complete_request(id, source_label, BridgeReply { ok, payload })
    }

    /// Convenience wrapper that attributes a reply to `"main"`.
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn report(&self, id: &str, ok: bool, payload: serde_json::Value) -> bool {
        self.report_from_window("main", id, ok, payload)
    }

    /// Sends a request event to a specific renderer window and blocks until a
    /// matching reply from that same window arrives or the timeout elapses.
    pub fn send_request_to(
        &self,
        window_label: &str,
        op: &str,
        args: serde_json::Value,
        timeout: Option<Duration>,
    ) -> Result<BridgeReply, BridgeError> {
        if !self.is_window_ready(window_label) {
            return Err(BridgeError::NotReady);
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
            map.insert(
                id.clone(),
                PendingRequest {
                    expected_window_label: window_label.to_string(),
                    tx,
                },
            );
        }

        if !self.is_window_ready(window_label) {
            let mut map = self.pending.lock().unwrap_or_else(|e| e.into_inner());
            map.remove(&id);
            return Err(BridgeError::NotReady);
        }

        let event_payload = serde_json::json!({
            "id": id,
            "op": op,
            "args": args,
        });

        if let Err(err) = emitter(window_label, event_payload) {
            let mut map = self.pending.lock().unwrap_or_else(|e| e.into_inner());
            map.remove(&id);
            return Err(BridgeError::EmitFailed(err));
        }

        let wait = timeout.unwrap_or(self.default_timeout);
        match rx.recv_timeout(wait) {
            Ok(Ok(reply)) => Ok(reply),
            Ok(Err(err)) => Err(err),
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

    /// Convenience wrapper sending a request to `"main"`.
    #[allow(dead_code)]
    pub fn send_request(
        &self,
        op: &str,
        args: serde_json::Value,
        timeout: Option<Duration>,
    ) -> Result<BridgeReply, BridgeError> {
        self.send_request_to("main", op, args, timeout)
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
        let captured_window = Arc::new(Mutex::new(String::new()));
        let captured_window_clone = Arc::clone(&captured_window);

        bridge.set_emitter(Arc::new(move |window_label, payload| {
            *captured_window_clone.lock().unwrap() = window_label.to_string();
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

        assert_eq!(*captured_window.lock().unwrap(), "main");
        assert!(reply.ok);
        assert_eq!(
            reply.payload,
            serde_json::json!({ "echoOp": "click", "ok": true })
        );
        assert_eq!(bridge.pending_count(), 0);
    }

    #[test]
    fn send_request_returns_not_ready_when_not_ready() {
        let bridge = DevTestBridge::with_emitter(Arc::new(|_, _| Ok(())));
        let err = bridge
            .send_request(
                "query",
                serde_json::json!({ "selector": "#app" }),
                Some(Duration::from_millis(100)),
            )
            .unwrap_err();
        assert_eq!(err, BridgeError::NotReady);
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

    #[test]
    fn cross_window_reply_is_rejected_without_disturbing_pending_request() {
        let bridge = Arc::new(DevTestBridge::new());
        let captured_id = Arc::new(Mutex::new(Option::<String>::None));
        let captured_id_clone = Arc::clone(&captured_id);

        bridge.set_emitter(Arc::new(move |window_label, payload| {
            assert_eq!(window_label, "main");
            *captured_id_clone.lock().unwrap() = payload["id"].as_str().map(str::to_string);
            Ok(())
        }));
        bridge.mark_ready("main");
        bridge.mark_ready("win-2");

        let bridge_req = Arc::clone(&bridge);
        let handle = thread::spawn(move || {
            bridge_req.send_request_to(
                "main",
                "query",
                serde_json::json!({ "selector": "#root" }),
                Some(Duration::from_secs(2)),
            )
        });

        let wait_start = std::time::Instant::now();
        let id = loop {
            if let Some(id) = captured_id.lock().unwrap().clone() {
                break id;
            }
            assert!(wait_start.elapsed() < Duration::from_millis(500));
            thread::sleep(Duration::from_millis(5));
        };

        // Spoofed reply from win-2 must be rejected and leave pending intact
        assert!(!bridge.complete_request(
            &id,
            "win-2",
            BridgeReply {
                ok: true,
                payload: serde_json::json!({ "spoofed": true }),
            }
        ));
        assert_eq!(bridge.pending_count(), 1);

        // Authentic reply from main succeeds
        assert!(bridge.complete_request(
            &id,
            "main",
            BridgeReply {
                ok: true,
                payload: serde_json::json!({ "from": "main" }),
            }
        ));

        let reply = handle.join().unwrap().expect("authentic reply should succeed");
        assert_eq!(reply.payload, serde_json::json!({ "from": "main" }));
        assert_eq!(bridge.pending_count(), 0);
    }

    #[test]
    fn window_close_and_reload_clear_readiness_fail_pending_fast_and_reject_stale_replies() {
        let bridge = Arc::new(DevTestBridge::new());
        let captured = Arc::new(Mutex::new(Vec::<(String, String)>::new()));
        let captured_clone = Arc::clone(&captured);

        bridge.set_emitter(Arc::new(move |window_label, payload| {
            let id = payload["id"].as_str().unwrap().to_string();
            captured_clone
                .lock()
                .unwrap()
                .push((window_label.to_string(), id));
            Ok(())
        }));

        bridge.mark_ready("main");
        bridge.mark_ready("win-2");
        assert!(bridge.is_ready());
        assert!(bridge.is_window_ready("win-2"));

        // 1. Window reload lifecycle for win-2
        let b_reload = Arc::clone(&bridge);
        let reload_start = std::time::Instant::now();
        let t_reload = thread::spawn(move || {
            b_reload.send_request_to(
                "win-2",
                "click",
                serde_json::json!({ "target": "btn" }),
                Some(Duration::from_secs(5)),
            )
        });

        let wait_start = std::time::Instant::now();
        let pre_reload_id = loop {
            let guard = captured.lock().unwrap();
            if let Some((_, id)) = guard.first() {
                break id.clone();
            }
            drop(guard);
            assert!(wait_start.elapsed() < Duration::from_millis(500));
            thread::sleep(Duration::from_millis(5));
        };

        bridge.mark_window_reloading("win-2");
        assert!(!bridge.is_window_ready("win-2"));
        assert!(bridge.is_ready(), "main readiness must remain unaffected");
        assert_eq!(bridge.pending_count(), 0);

        let err = t_reload.join().unwrap().unwrap_err();
        assert_eq!(err, BridgeError::Unavailable);
        assert!(
            reload_start.elapsed() < Duration::from_secs(1),
            "pending request must fail immediately on reload, not wait for 5s timeout"
        );

        // Stale pre-reload reply must be rejected
        assert!(!bridge.report_from_window(
            "win-2",
            &pre_reload_id,
            true,
            serde_json::json!({ "stale": true }),
        ));

        // Re-ready after reload succeeds and routes to win-2
        assert!(bridge.report_from_window(
            "win-2",
            READY_REPORT_ID,
            true,
            serde_json::json!({ "ready": true }),
        ));
        assert!(bridge.is_window_ready("win-2"));

        // 2. Window close lifecycle for win-2
        let b_close = Arc::clone(&bridge);
        let close_start = std::time::Instant::now();
        let t_close = thread::spawn(move || {
            b_close.send_request_to(
                "win-2",
                "query",
                serde_json::json!({ "selector": "#app" }),
                Some(Duration::from_secs(5)),
            )
        });

        let wait_start = std::time::Instant::now();
        let pre_close_id = loop {
            let guard = captured.lock().unwrap();
            if guard.len() >= 2 {
                break guard[1].1.clone();
            }
            drop(guard);
            assert!(wait_start.elapsed() < Duration::from_millis(500));
            thread::sleep(Duration::from_millis(5));
        };

        bridge.mark_window_closed("win-2");
        assert!(!bridge.is_window_ready("win-2"));
        assert!(bridge.is_ready(), "main readiness must remain unaffected");
        assert_eq!(bridge.pending_count(), 0);

        let err = t_close.join().unwrap().unwrap_err();
        assert_eq!(err, BridgeError::Unavailable);
        assert!(close_start.elapsed() < Duration::from_secs(1));

        // Late reply after close must be rejected
        assert!(!bridge.report_from_window(
            "win-2",
            &pre_close_id,
            true,
            serde_json::json!({ "late": true }),
        ));
    }
}
