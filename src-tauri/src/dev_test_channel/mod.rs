#![cfg(all(feature = "desktop", feature = "dev-test-channel"))]

//! Dev-only controlled Tauri test channel (compile-time gated behind
//! `desktop` + `dev-test-channel` features).
//!
//! M2 provides the compile-time gate and module skeleton; M3 adds the runtime
//! gate, auth, and loopback listener; M4 adds the request-reply bridge,
//! contract routes, and sensitive value redaction.

pub mod auth;
pub mod bridge;
pub mod gate;
pub mod redact;
pub mod routes;
pub mod server;

use crate::app_data;
use crate::host_context::HostContext;
use crate::log_file::append_line_blocking;
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::Manager;

pub struct DevTestChannelState {
    bridge: Arc<bridge::DevTestBridge>,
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
            bridge: Arc::new(bridge::DevTestBridge::new()),
            server: Mutex::new(None),
        }
    }

    pub fn bridge(&self) -> Arc<bridge::DevTestBridge> {
        Arc::clone(&self.bridge)
    }

    pub fn bridge_ready_flag(&self) -> Arc<AtomicBool> {
        self.bridge.bridge_ready_flag()
    }

    #[allow(dead_code)]
    pub fn is_bridge_ready(&self) -> bool {
        self.bridge.is_ready()
    }

    #[allow(dead_code)]
    pub fn set_bridge_ready(&self, ready: bool) {
        self.bridge.set_ready(ready);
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

pub(crate) fn start_with_logger_and_routes<F: FnMut(&str)>(
    gate_decision: Result<gate::RuntimeGateConfig, gate::GateRejection>,
    state: &DevTestChannelState,
    route_handler: Option<server::RouteHandler>,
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
    let mut server_config = server::ServerConfig::new(token.clone(), state.bridge_ready_flag());
    server_config.route_handler = route_handler;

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

#[allow(dead_code)]
pub(crate) fn start_with_logger<F: FnMut(&str)>(
    gate_decision: Result<gate::RuntimeGateConfig, gate::GateRejection>,
    state: &DevTestChannelState,
    log_fn: F,
) -> Option<u16> {
    start_with_logger_and_routes(gate_decision, state, None, log_fn)
}

fn spawn_bridge_start_signal(
    host: HostContext,
    bridge: Arc<bridge::DevTestBridge>,
    label: String,
) {
    let signal_payload = serde_json::json!({ "version": "1" });
    host.emit_to(&label, bridge::EVENT_BRIDGE_START, signal_payload.clone());
    let _ = std::thread::Builder::new()
        .name("dev-test-bridge-signal".into())
        .spawn(move || {
            for _ in 0..30 {
                if bridge.is_window_ready(&label) || host.app().get_webview_window(&label).is_none() {
                    break;
                }
                std::thread::sleep(Duration::from_millis(300));
                if bridge.is_window_ready(&label) || host.app().get_webview_window(&label).is_none() {
                    break;
                }
                host.emit_to(&label, bridge::EVENT_BRIDGE_START, signal_payload.clone());
            }
        });
}

/// Emits the dev-test bridge start signal to a newly created or reloaded window.
pub fn notify_window_created(app: &tauri::AppHandle, label: &str) {
    let Some(state) = app.try_state::<DevTestChannelState>() else {
        return;
    };
    if state.port().is_none() {
        return;
    }
    spawn_bridge_start_signal(
        HostContext::from_app(app.clone()),
        state.bridge(),
        label.to_string(),
    );
}

/// Clears readiness and fails in-flight requests when a window begins loading/reloading.
pub fn notify_window_reloading(app: &tauri::AppHandle, label: &str) {
    if let Some(state) = app.try_state::<DevTestChannelState>() {
        state.bridge().mark_window_reloading(label);
    }
}

/// Clears readiness and fails in-flight requests when a window is destroyed.
pub fn notify_window_closed(app: &tauri::AppHandle, label: &str) {
    if let Some(state) = app.try_state::<DevTestChannelState>() {
        state.bridge().mark_window_closed(label);
    }
}

/// Runtime entry point invoked from `lib.rs` setup.
pub fn start(app: &tauri::AppHandle) {
    let gate_decision = gate::evaluate_runtime_gate_with_snapshot();
    let log_data_dir = match &gate_decision {
        Ok(cfg) => Some(cfg.data_dir.clone()),
        Err(_) => app_data::app_data_dir_opt(app),
    };
    let state = app.state::<DevTestChannelState>();

    let host_ctx = HostContext::from_app(app.clone());
    let host_for_emit = host_ctx.clone();
    state.bridge().set_emitter(Arc::new(move |window_label, payload| {
        if host_for_emit.app().get_webview_window(window_label).is_none() {
            return Err("window_not_found".to_string());
        }
        host_for_emit.emit_to(window_label, bridge::EVENT_REQUEST, payload);
        Ok(())
    }));

    let host_for_windows = host_ctx.clone();
    let bridge_for_windows = state.bridge();
    let windows_provider: routes::WindowStatusProvider = Arc::new(move || {
        let mut windows: Vec<routes::WindowStatus> = host_for_windows
            .app()
            .webview_windows()
            .into_iter()
            .map(|(label, window)| {
                let bridge_ready = bridge_for_windows.is_window_ready(&label);
                routes::WindowStatus {
                    label,
                    title: window.title().ok(),
                    focused: window.is_focused().unwrap_or(false),
                    bridge_ready,
                }
            })
            .collect();
        windows.sort_by(|a, b| a.label.cmp(&b.label));
        windows
    });

    let log_dir_for_routes = log_data_dir.clone();
    let route_log_sink: routes::RouteLogSink = Arc::new(move |msg: &str| {
        log_channel_message(log_dir_for_routes.as_deref(), msg);
    });

    let app_for_remote = app.clone();
    let remote_access_provider: routes::RemoteAccessProvider = Arc::new(move || {
        app_for_remote
            .try_state::<crate::remote_server::RustRemoteServerState>()
            .and_then(|remote_state| remote_state.connection_info())
    });

    let route_handler = routes::build_route_handler(routes::RouteContext {
        bridge: state.bridge(),
        windows_provider,
        remote_access_provider: Some(remote_access_provider),
        timeout: bridge::DEFAULT_BRIDGE_TIMEOUT,
        log_sink: Some(route_log_sink),
    });

    let started_port =
        start_with_logger_and_routes(gate_decision, state.inner(), Some(route_handler), |msg| {
            log_channel_message(log_data_dir.as_deref(), msg);
        });

    if started_port.is_some() {
        spawn_bridge_start_signal(host_ctx, state.bridge(), "main".to_string());
    }
}

pub fn handle_report(
    state: &DevTestChannelState,
    source_label: &str,
    id: &str,
    ok: bool,
    payload: serde_json::Value,
) -> bool {
    state
        .bridge()
        .report_from_window(source_label, id, ok, payload)
}

/// Frontend-to-Rust reply command invoked by the renderer dev-test bridge.
#[tauri::command]
pub fn dev_test_channel_report(
    state: tauri::State<'_, DevTestChannelState>,
    window: tauri::WebviewWindow,
    id: String,
    ok: bool,
    payload: serde_json::Value,
) -> Result<(), String> {
    handle_report(state.inner(), window.label(), &id, ok, payload);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn state_and_handle_report_update_readiness_and_ignore_unknown_ids() {
        let state = DevTestChannelState::new();
        assert!(!state.is_bridge_ready());

        assert!(!handle_report(
            &state,
            "main",
            "req-unknown-1",
            true,
            serde_json::json!({ "ok": true }),
        ));

        assert!(handle_report(
            &state,
            "win-2",
            bridge::READY_REPORT_ID,
            true,
            serde_json::json!({ "ready": true }),
        ));
        assert!(state.bridge().is_window_ready("win-2"));
        assert!(!state.is_bridge_ready());

        assert!(handle_report(
            &state,
            "main",
            bridge::READY_REPORT_ID,
            true,
            serde_json::json!({ "ready": true }),
        ));
        assert!(state.is_bridge_ready());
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
