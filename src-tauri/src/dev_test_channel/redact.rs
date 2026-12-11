//! Sensitive target detection, value redaction, and safe log sanitization for
//! the dev-only test channel.

pub const REDACTED_PLACEHOLDER: &str = "***";

const SENSITIVE_KEYWORDS: &[&str] = &[
    "token",
    "fingerprint",
    "secret",
    "password",
    "credential",
    "api_key",
    "apikey",
    "private_key",
];

/// Returns true when the target key represents a sensitive field whose value
/// must never be returned in plaintext or written to logs.
pub fn is_sensitive_target(target: &str) -> bool {
    let lower = target.to_ascii_lowercase();
    SENSITIVE_KEYWORDS.iter().any(|kw| lower.contains(kw))
}

/// Redacts `get-value` payloads when the target is sensitive or the payload
/// itself carries `sensitive: true` / `redacted: true`.
pub fn redact_value_response(target: &str, payload: &serde_json::Value) -> serde_json::Value {
    let sensitive_flag = payload
        .get("sensitive")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let already_redacted = payload
        .get("redacted")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    if is_sensitive_target(target) || sensitive_flag || already_redacted {
        return serde_json::json!({
            "value": REDACTED_PLACEHOLDER,
            "redacted": true,
        });
    }

    let value = payload
        .get("value")
        .cloned()
        .unwrap_or_else(|| payload.clone());
    serde_json::json!({
        "value": value,
        "redacted": false,
    })
}

/// Replaces any sensitive plaintext fragments in a log line with `***`.
#[allow(dead_code)]
pub fn sanitize_log_message(message: &str, sensitive_values: &[&str]) -> String {
    let mut sanitized = message.to_string();
    for secret in sensitive_values {
        if !secret.is_empty() {
            sanitized = sanitized.replace(secret, REDACTED_PLACEHOLDER);
        }
    }
    sanitized
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_known_sensitive_targets_and_allows_normal_targets() {
        assert!(is_sensitive_target("settings_token_field"));
        assert!(is_sensitive_target("settings_fingerprint_field"));
        assert!(is_sensitive_target("settings_remote_access_token"));
        assert!(is_sensitive_target("SETTINGS_TOKEN_FIELD"));
        assert!(!is_sensitive_target("profiles_url_input"));
        assert!(!is_sensitive_target("claude-input"));
        assert!(!is_sensitive_target("settings_open"));
    }

    #[test]
    fn redacts_sensitive_target_and_sensitive_flag_in_get_value_response() {
        let secret = "super-secret-remote-token-999";

        let by_target = redact_value_response(
            "settings_token_field",
            &serde_json::json!({ "value": secret }),
        );
        assert_eq!(
            by_target,
            serde_json::json!({ "redacted": true, "value": "***" })
        );

        let by_fingerprint = redact_value_response(
            "settings_fingerprint_field",
            &serde_json::json!({ "value": "sha256:abcdef123456" }),
        );
        assert_eq!(
            by_fingerprint,
            serde_json::json!({ "redacted": true, "value": "***" })
        );

        let by_flag = redact_value_response(
            "custom_field",
            &serde_json::json!({ "value": secret, "sensitive": true }),
        );
        assert_eq!(
            by_flag,
            serde_json::json!({ "redacted": true, "value": "***" })
        );

        let normal = redact_value_response(
            "claude-input",
            &serde_json::json!({ "value": "hello world" }),
        );
        assert_eq!(
            normal,
            serde_json::json!({ "redacted": false, "value": "hello world" })
        );
    }

    #[test]
    fn sanitize_log_message_strips_sensitive_plaintext() {
        let secret = "tok_live_very_secret_value";
        let raw = format!("get-value target=settings_token_field value={secret}");
        let cleaned = sanitize_log_message(&raw, &[secret]);
        assert!(!cleaned.contains(secret));
        assert!(cleaned.contains(REDACTED_PLACEHOLDER));
    }
}
