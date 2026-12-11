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

/// Runtime entry point invoked from `lib.rs` setup.
pub fn start(app: &tauri::AppHandle) {
    let config = match gate::evaluate_runtime_gate_from_env() {
        Ok(cfg) => cfg,
        Err(reason) => {
            let msg = server::format_skipped_log_message(&reason);
            let data_dir = app_data::app_data_dir_opt(app);
            log_channel_message(data_dir.as_deref(), &msg);
            return;
        }
    };

    let token = auth::generate_token();
    let state = app.state::<DevTestChannelState>();
    let server_config = server::ServerConfig::new(token.clone(), state.bridge_ready_flag());

    let handle = match server::start_server(server_config) {
        Ok(handle) => handle,
        Err(err) => {
            let msg = format!("dev-test-channel failed to bind loopback listener: {err}");
            log_channel_message(Some(&config.data_dir), &msg);
            return;
        }
    };

    let port = handle.port();
    if let Err(err) = gate::write_channel_info(&config.data_dir, port, &token) {
        handle.shutdown();
        let msg = format!("dev-test-channel failed to write channel info: {err}");
        log_channel_message(Some(&config.data_dir), &msg);
        return;
    }

    state.set_server(handle);
    let started_msg = server::format_started_log_message(port);
    log_channel_message(Some(&config.data_dir), &started_msg);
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
}
