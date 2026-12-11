#![cfg(all(feature = "desktop", feature = "dev-test-channel"))]

//! Dev-only controlled Tauri test channel (compile-time gated behind
//! `desktop` + `dev-test-channel` features).
//!
//! M2 provides the compile-time gate and module skeleton; M3 adds the runtime
//! gate, auth, and loopback listener; M4 adds the request-reply bridge.

#[derive(Default)]
pub struct DevTestChannelState;

impl DevTestChannelState {
    pub fn new() -> Self {
        Self
    }
}

/// Runtime entry point invoked from `lib.rs` setup (implemented in M3).
pub fn start(_app: &tauri::AppHandle) {}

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
}
