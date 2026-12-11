#![cfg(all(feature = "desktop", feature = "dev-test-channel"))]

//! Dev-only controlled Tauri test channel (compile-time gated behind
//! `desktop` + `dev-test-channel` features).
//!
//! M2 provides the compile-time gate and module skeleton; M3 adds the runtime
//! gate, auth, and loopback listener; M4 adds the request-reply bridge.

pub mod auth;
pub mod gate;
pub mod server;

use crate::app_data;
use crate::log_file::append_line_blocking;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::Manager;

pub struct DevTestChannelState {
    bridge_ready: Arc<AtomicBool>,
    server: Mutex<Option<server::ServerHandle>>,
}

impl Default for DevTestChannelState {
    fn default() -> Self {
        Self::new()
    }
}

impl DevTestChannelState {
    pub fn new() -> Self {
        Self {
            bridge_ready: Arc::new(AtomicBool::new(false)),
            server: Mutex::new(None),
        }
    }

    pub fn bridge_ready_flag(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.bridge_ready)
    }

    #[allow(dead_code)]
    pub fn is_bridge_ready(&self) -> bool {
        self.bridge_ready.load(Ordering::SeqCst)
    }

    #[allow(dead_code)]
    pub fn set_bridge_ready(&self, ready: bool) {
        self.bridge_ready.store(ready, Ordering::SeqCst);
    }

    pub fn set_server(&self, handle: server::ServerHandle) {
        if let Ok(mut guard) = self.server.lock() {
            if let Some(prev) = guard.replace(handle) {
                prev.shutdown();
            }
        }
    }

    #[allow(dead_code)]
    pub fn port(&self) -> Option<u16> {
        self.server
            .lock()
            .ok()
            .and_then(|guard| guard.as_ref().map(|handle| handle.port()))
    }

    #[allow(dead_code)]
    pub fn shutdown(&self) {
        if let Ok(mut guard) = self.server.lock() {
            if let Some(handle) = guard.take() {
                handle.shutdown();
            }
        }
    }
}

fn format_debug_log_line(message: &str) -> String {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or_default();
    format!("{millis} [dev-test-channel] {message}\n")
}

fn log_channel_message(data_dir: Option<&Path>, message: &str) {
    eprintln!("[dev-test-channel] {message}");
    if let Some(dir) = data_dir {
        let log_path = dir.join("logs").join("debug.log");
        let line = format_debug_log_line(message);
        let _ = append_line_blocking(&log_path, &line);
    }
}

pub(crate) fn start_with_logger<F: FnMut(&str)>(
    gate_decision: Result<gate::RuntimeGateConfig, gate::GateRejection>,
    state: &DevTestChannelState,
    mut log_fn: F,
) -> Option<u16> {
    let config = match gate_decision {
        Ok(cfg) => cfg,
        Err(reason) => {
            let msg = server::format_skipped_log_message(&reason);
            log_fn(&msg);
            return None;
        }
    };

    let token = auth::generate_token();
    let server_config = server::ServerConfig::new(token.clone(), state.bridge_ready_flag());

    let handle = match server::start_server(server_config) {
        Ok(handle) => handle,
        Err(err) => {
            let msg = format!("dev-test-channel failed to bind loopback listener: {err}");
            log_fn(&msg);
            return None;
        }
    };

    let port = handle.port();
    if let Err(err) = gate::write_channel_info(&config.data_dir, port, &token) {
        handle.shutdown();
        let msg = format!("dev-test-channel failed to write channel info: {err}");
        log_fn(&msg);
        return None;
    }

    state.set_server(handle);
    let started_msg = server::format_started_log_message(port);
    log_fn(&started_msg);
    Some(port)
}

/// Runtime entry point invoked from `lib.rs` setup.
pub fn start(app: &tauri::AppHandle) {
    let gate_decision = gate::evaluate_runtime_gate_with_snapshot();
    let log_data_dir = match &gate_decision {
        Ok(cfg) => Some(cfg.data_dir.clone()),
        Err(_) => app_data::app_data_dir_opt(app),
    };
    let state = app.state::<DevTestChannelState>();
    start_with_logger(gate_decision, state.inner(), |msg| {
        log_channel_message(log_data_dir.as_deref(), msg);
    });
}

/// Frontend-to-Rust reply command stub (implemented in M4).
#[tauri::command]
pub fn dev_test_channel_report(
    _id: String,
    _ok: bool,
    _payload: serde_json::Value,
) -> Result<(), String> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn state_and_report_stub_compile_and_succeed() {
        let _state = DevTestChannelState::new();
        let result = dev_test_channel_report(
            "req-skeleton-1".to_string(),
            true,
            serde_json::json!({ "ok": true }),
        );
        assert_eq!(result, Ok(()));
    }

    #[test]
    fn debug_log_line_never_contains_token() {
        let token = auth::generate_token();
        let msg = server::format_started_log_message(45678);
        let line = format_debug_log_line(&msg);
        assert!(line.contains("[dev-test-channel] dev-test-channel started on 127.0.0.1:45678\n"));
        assert!(!line.contains(&token));
    }

    #[test]
    fn start_with_logger_end_to_end_writes_0600_info_and_never_logs_real_token() {
        let dir = std::env::temp_dir().join(format!(
            "bat-dtc-start-e2e-{}-{:016x}",
            std::process::id(),
            rand::random::<u64>()
        ));
        std::fs::create_dir_all(&dir).expect("create temp dir");

        let state = DevTestChannelState::new();
        let mut captured_logs = Vec::new();
        let bound_port = start_with_logger(
            Ok(gate::RuntimeGateConfig {
                data_dir: dir.clone(),
            }),
            &state,
            |msg| {
                captured_logs.push(msg.to_string());
                log_channel_message(Some(&dir), msg);
            },
        )
        .expect("dev-test-channel should start");

        assert_eq!(state.port(), Some(bound_port));

        let info_path = gate::channel_info_path(&dir);
        let raw_info = std::fs::read_to_string(&info_path).expect("read channel info");
        let parsed: serde_json::Value = serde_json::from_str(&raw_info).expect("parse info json");
        assert_eq!(parsed["port"], serde_json::json!(bound_port));
        let real_token = parsed["token"]
            .as_str()
            .expect("token string in dev-test-channel.json");
        assert_eq!(real_token.len(), auth::TOKEN_HEX_LEN);
        assert!(real_token.bytes().all(|b| b.is_ascii_hexdigit()));

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&info_path)
                .expect("info metadata")
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600, "dev-test-channel.json must be 0600");
        }

        // Captured logger lines must record loopback address and never contain the real token
        assert!(
            captured_logs
                .iter()
                .any(|line| line.contains(&format!("127.0.0.1:{bound_port}"))),
            "expected logger output to contain 127.0.0.1:{bound_port}, got {captured_logs:?}"
        );
        assert!(
            captured_logs.iter().all(|line| !line.contains(real_token)),
            "logger output must never contain the real token"
        );

        // Persisted debug.log must also contain the loopback port and never contain the real token
        let debug_log =
            std::fs::read_to_string(dir.join("logs").join("debug.log")).expect("read debug.log");
        assert!(debug_log.contains(&format!("127.0.0.1:{bound_port}")));
        assert!(!debug_log.contains(real_token));

        state.shutdown();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn start_with_logger_rejects_when_pre_init_snapshot_saw_missing_dir() {
        let missing = std::env::temp_dir().join(format!(
            "bat-dtc-start-preinit-{}-{:016x}",
            std::process::id(),
            rand::random::<u64>()
        ));
        let _ = std::fs::remove_dir_all(&missing);

        let snapshot = gate::PreInitGateSnapshot::capture(Some("1"), missing.to_str());
        // Simulate scope_desktop_instance creating the directory before start() runs
        std::fs::create_dir_all(&missing).expect("simulate scope_desktop_instance");

        let state = DevTestChannelState::new();
        let mut captured_logs = Vec::new();
        let port = start_with_logger(snapshot.evaluate(), &state, |msg| {
            captured_logs.push(msg.to_string());
        });

        assert_eq!(port, None);
        assert_eq!(state.port(), None);
        assert!(!gate::channel_info_path(&missing).exists());
        assert!(
            captured_logs.iter().any(|l| l.contains("not started")),
            "expected skipped log message, got {captured_logs:?}"
        );

        let _ = std::fs::remove_dir_all(&missing);
    }
}
