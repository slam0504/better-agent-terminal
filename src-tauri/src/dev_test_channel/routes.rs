//! HTTP contract routes for the dev-only test channel.

use crate::dev_test_channel::bridge::{BridgeError, BridgeReply, DevTestBridge};
use crate::dev_test_channel::redact::redact_value_response;
use crate::dev_test_channel::server::{HttpRequest, HttpResponse, RouteHandler};
use serde_json::{json, Map, Value};
use std::sync::Arc;
use std::time::Duration;

#[derive(Debug, Clone, serde::Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WindowStatus {
    pub label: String,
    pub title: Option<String>,
    pub focused: bool,
    pub bridge_ready: bool,
}

pub type WindowStatusProvider = Arc<dyn Fn() -> Vec<WindowStatus> + Send + Sync>;
pub type RouteLogSink = Arc<dyn Fn(&str) + Send + Sync>;

pub struct RouteContext {
    pub bridge: Arc<DevTestBridge>,
    pub windows_provider: WindowStatusProvider,
    pub timeout: Duration,
    pub log_sink: Option<RouteLogSink>,
}

impl RouteContext {
    fn log(&self, message: &str) {
        if let Some(sink) = &self.log_sink {
            sink(message);
        }
    }
}

fn parse_json_object(body: &[u8]) -> Result<Map<String, Value>, HttpResponse> {
    let parsed: Value = serde_json::from_slice(body)
        .map_err(|_| HttpResponse::bad_request("invalid json body"))?;
    match parsed {
        Value::Object(map) => Ok(map),
        _ => Err(HttpResponse::bad_request("json body must be an object")),
    }
}

fn optional_non_empty_str<'a>(obj: &'a Map<String, Value>, field: &str) -> Option<&'a str> {
    obj.get(field)
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
}

fn require_non_empty_str<'a>(
    obj: &'a Map<String, Value>,
    field: &str,
) -> Result<&'a str, HttpResponse> {
    optional_non_empty_str(obj, field).ok_or_else(|| {
        HttpResponse::bad_request(&format!(
            "missing or empty required string field: {field}"
        ))
    })
}

fn require_str<'a>(obj: &'a Map<String, Value>, field: &str) -> Result<&'a str, HttpResponse> {
    match obj.get(field).and_then(Value::as_str) {
        Some(value) => Ok(value),
        None => Err(HttpResponse::bad_request(&format!(
            "missing required string field: {field}"
        ))),
    }
}

fn map_bridge_error(err: BridgeError) -> HttpResponse {
    match err {
        BridgeError::Unavailable | BridgeError::NotReady => HttpResponse::json(
            503,
            "Service Unavailable",
            &json!({ "error": "bridge_unavailable" }),
        ),
        BridgeError::Timeout => HttpResponse::json(
            504,
            "Gateway Timeout",
            &json!({ "error": "bridge_timeout" }),
        ),
        BridgeError::EmitFailed(message) => HttpResponse::json(
            502,
            "Bad Gateway",
            &json!({ "error": "bridge_emit_failed", "message": message }),
        ),
    }
}

fn window_not_found_response(window_label: &str) -> HttpResponse {
    HttpResponse::json(
        404,
        "Not Found",
        &json!({ "error": "window_not_found", "window": window_label }),
    )
}

fn ensure_window_exists(
    ctx: &RouteContext,
    window_label: &str,
) -> Result<Vec<WindowStatus>, HttpResponse> {
    let windows = (ctx.windows_provider)();
    if windows.iter().any(|w| w.label == window_label) {
        Ok(windows)
    } else {
        Err(window_not_found_response(window_label))
    }
}

fn window_from_query(req: &HttpRequest) -> Result<String, HttpResponse> {
    let params = req
        .query_params()
        .map_err(|msg| HttpResponse::bad_request(&msg))?;
    let mut selected: Option<String> = None;
    for (key, value) in params {
        if key == "window" {
            if selected.is_some() {
                return Err(HttpResponse::bad_request("duplicate window query parameter"));
            }
            if value.trim().is_empty() {
                return Err(HttpResponse::bad_request("empty window query parameter"));
            }
            selected = Some(value);
        }
    }
    Ok(selected.unwrap_or_else(|| "main".to_string()))
}

fn optional_window_from_body<'a>(obj: &'a Map<String, Value>) -> Result<&'a str, HttpResponse> {
    match obj.get("window") {
        None => Ok("main"),
        Some(Value::String(val)) => {
            if val.trim().is_empty() {
                Err(HttpResponse::bad_request("empty string field: window"))
            } else {
                Ok(val.as_str())
            }
        }
        Some(_) => Err(HttpResponse::bad_request("invalid non-string field: window")),
    }
}

fn map_remote_failure(reply: BridgeReply) -> HttpResponse {
    let mut body = match reply.payload {
        Value::Object(map) => map,
        other => {
            let mut map = Map::new();
            map.insert("ok".into(), Value::Bool(false));
            map.insert("error".into(), Value::String("bridge_error".into()));
            map.insert("detail".into(), other);
            map
        }
    };
    body.entry("ok".to_string()).or_insert(Value::Bool(false));
    let err_code = body
        .get("error")
        .and_then(Value::as_str)
        .unwrap_or("bridge_error")
        .to_string();
    body.entry("error".to_string())
        .or_insert_with(|| Value::String(err_code.clone()));

    let (status, reason) = match err_code.as_str() {
        "unknown_target" | "invalid_target" | "bad_request" => (400, "Bad Request"),
        _ => (502, "Bad Gateway"),
    };
    HttpResponse::json(status, reason, &Value::Object(body))
}

fn handle_status(ctx: &RouteContext, req: &HttpRequest) -> HttpResponse {
    let window_label = match window_from_query(req) {
        Ok(label) => label,
        Err(resp) => return resp,
    };
    if let Err(resp) = ensure_window_exists(ctx, &window_label) {
        return resp;
    }

    match ctx
        .bridge
        .send_request_to(&window_label, "status", json!({}), Some(ctx.timeout))
    {
        Ok(reply) if reply.ok => {
            let windows = (ctx.windows_provider)();
            let panel = reply
                .payload
                .get("panel")
                .cloned()
                .unwrap_or(reply.payload);
            HttpResponse::json(
                200,
                "OK",
                &json!({
                    "windows": windows,
                    "panel": panel,
                }),
            )
        }
        Ok(reply) => map_remote_failure(reply),
        Err(err) => map_bridge_error(err),
    }
}

fn handle_query(ctx: &RouteContext, req: &HttpRequest) -> HttpResponse {
    let obj = match parse_json_object(&req.body) {
        Ok(obj) => obj,
        Err(resp) => return resp,
    };
    let window_label = match optional_window_from_body(&obj) {
        Ok(label) => label,
        Err(resp) => return resp,
    };
    let selector = optional_non_empty_str(&obj, "selector");
    let target = optional_non_empty_str(&obj, "target");

    let mut args = Map::new();
    if let Some(sel) = selector {
        args.insert("selector".to_string(), Value::String(sel.to_string()));
    }
    if let Some(tgt) = target {
        args.insert("target".to_string(), Value::String(tgt.to_string()));
    }
    if args.is_empty() {
        return HttpResponse::bad_request(
            "missing or empty required string field: selector or target",
        );
    }
    if let Err(resp) = ensure_window_exists(ctx, window_label) {
        return resp;
    }

    match (selector, target) {
        (Some(sel), Some(tgt)) => ctx.log(&format!(
            "bridge op=query window={window_label} selector={sel} target={tgt}"
        )),
        (Some(sel), None) => {
            ctx.log(&format!("bridge op=query window={window_label} selector={sel}"))
        }
        (None, Some(tgt)) => {
            ctx.log(&format!("bridge op=query window={window_label} target={tgt}"))
        }
        (None, None) => unreachable!(),
    }

    match ctx
        .bridge
        .send_request_to(window_label, "query", Value::Object(args), Some(ctx.timeout))
    {
        Ok(reply) if reply.ok => HttpResponse::json(200, "OK", &reply.payload),
        Ok(reply) => map_remote_failure(reply),
        Err(err) => map_bridge_error(err),
    }
}

fn handle_click(ctx: &RouteContext, req: &HttpRequest) -> HttpResponse {
    let obj = match parse_json_object(&req.body) {
        Ok(obj) => obj,
        Err(resp) => return resp,
    };
    let window_label = match optional_window_from_body(&obj) {
        Ok(label) => label,
        Err(resp) => return resp,
    };
    let target = match require_non_empty_str(&obj, "target") {
        Ok(val) => val,
        Err(resp) => return resp,
    };
    if let Err(resp) = ensure_window_exists(ctx, window_label) {
        return resp;
    }

    ctx.log(&format!("bridge op=click window={window_label} target={target}"));
    match ctx.bridge.send_request_to(
        window_label,
        "click",
        json!({ "target": target }),
        Some(ctx.timeout),
    ) {
        Ok(reply) if reply.ok => HttpResponse::json(200, "OK", &reply.payload),
        Ok(reply) => map_remote_failure(reply),
        Err(err) => map_bridge_error(err),
    }
}

fn handle_set_value(ctx: &RouteContext, req: &HttpRequest) -> HttpResponse {
    let obj = match parse_json_object(&req.body) {
        Ok(obj) => obj,
        Err(resp) => return resp,
    };
    let window_label = match optional_window_from_body(&obj) {
        Ok(label) => label,
        Err(resp) => return resp,
    };
    let target = match require_non_empty_str(&obj, "target") {
        Ok(val) => val,
        Err(resp) => return resp,
    };
    let value = match require_str(&obj, "value") {
        Ok(val) => val,
        Err(resp) => return resp,
    };
    if let Err(resp) = ensure_window_exists(ctx, window_label) {
        return resp;
    }

    // Never log the value itself to avoid leaking sensitive inputs.
    ctx.log(&format!(
        "bridge op=set-value window={window_label} target={target} value=[omitted]"
    ));
    match ctx.bridge.send_request_to(
        window_label,
        "set-value",
        json!({ "target": target, "value": value }),
        Some(ctx.timeout),
    ) {
        Ok(reply) if reply.ok => HttpResponse::json(200, "OK", &reply.payload),
        Ok(reply) => map_remote_failure(reply),
        Err(err) => map_bridge_error(err),
    }
}

fn handle_get_value(ctx: &RouteContext, req: &HttpRequest) -> HttpResponse {
    let obj = match parse_json_object(&req.body) {
        Ok(obj) => obj,
        Err(resp) => return resp,
    };
    let window_label = match optional_window_from_body(&obj) {
        Ok(label) => label,
        Err(resp) => return resp,
    };
    let target = match require_non_empty_str(&obj, "target") {
        Ok(val) => val,
        Err(resp) => return resp,
    };
    if let Err(resp) = ensure_window_exists(ctx, window_label) {
        return resp;
    }

    match ctx.bridge.send_request_to(
        window_label,
        "get-value",
        json!({ "target": target }),
        Some(ctx.timeout),
    ) {
        Ok(reply) if reply.ok => {
            let safe_payload = redact_value_response(target, &reply.payload);
            let is_redacted = safe_payload
                .get("redacted")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            // Never log the field value (redacted or otherwise).
            ctx.log(&format!(
                "bridge op=get-value window={window_label} target={target} redacted={is_redacted}"
            ));
            HttpResponse::json(200, "OK", &safe_payload)
        }
        Ok(reply) => map_remote_failure(reply),
        Err(err) => map_bridge_error(err),
    }
}

pub fn build_route_handler(ctx: RouteContext) -> RouteHandler {
    let ctx = Arc::new(ctx);
    Arc::new(move |req: &HttpRequest| -> Option<HttpResponse> {
        match (req.method.as_str(), req.path.as_str()) {
            ("GET", "/v1/status") => Some(handle_status(&ctx, req)),
            ("POST", "/v1/query") => Some(handle_query(&ctx, req)),
            ("POST", "/v1/click") => Some(handle_click(&ctx, req)),
            ("POST", "/v1/set-value") => Some(handle_set_value(&ctx, req)),
            ("POST", "/v1/get-value") => Some(handle_get_value(&ctx, req)),
            _ => None,
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dev_test_channel::auth::generate_token;
    use crate::dev_test_channel::bridge::READY_REPORT_ID;
    use crate::dev_test_channel::server::{start_server, ServerConfig};
    use std::io::{Read, Write};
    use std::net::TcpStream;
    use std::sync::Mutex;
    use std::thread;

    fn send_http(
        port: u16,
        token: &str,
        method: &str,
        path: &str,
        body: Option<&str>,
    ) -> (u16, serde_json::Value) {
        let payload = body.unwrap_or("");
        let req = format!(
            "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{payload}",
            payload.len()
        );
        let mut stream = TcpStream::connect(("127.0.0.1", port)).expect("connect");
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .expect("timeout");
        stream.write_all(req.as_bytes()).expect("write");
        stream.flush().expect("flush");

        let mut buf = Vec::new();
        let _ = stream.read_to_end(&mut buf);
        let text = String::from_utf8_lossy(&buf);
        let status = text
            .lines()
            .next()
            .and_then(|l| l.split_whitespace().nth(1))
            .and_then(|c| c.parse::<u16>().ok())
            .unwrap_or(0);
        let raw_body = text
            .split_once("\r\n\r\n")
            .map(|(_, b)| b)
            .unwrap_or("{}");
        let json = serde_json::from_str(raw_body).unwrap_or_else(|_| serde_json::json!({}));
        (status, json)
    }

    fn start_test_server_with_windows(
        bridge: Arc<DevTestBridge>,
        timeout: Duration,
        log_sink: Option<RouteLogSink>,
        windows_provider: WindowStatusProvider,
    ) -> (crate::dev_test_channel::server::ServerHandle, String) {
        let token = generate_token();
        let handler = build_route_handler(RouteContext {
            bridge: Arc::clone(&bridge),
            windows_provider,
            timeout,
            log_sink,
        });
        let mut config = ServerConfig::new(token.clone(), bridge.bridge_ready_flag());
        config.route_handler = Some(handler);
        let handle = start_server(config).expect("start test server");
        (handle, token)
    }

    fn start_test_server(
        bridge: Arc<DevTestBridge>,
        timeout: Duration,
        log_sink: Option<RouteLogSink>,
    ) -> (crate::dev_test_channel::server::ServerHandle, String) {
        let bridge_for_windows = Arc::clone(&bridge);
        let windows_provider: WindowStatusProvider = Arc::new(move || {
            vec![WindowStatus {
                label: "main".to_string(),
                title: Some("Better Agent Terminal".to_string()),
                focused: true,
                bridge_ready: bridge_for_windows.is_window_ready("main"),
            }]
        });
        start_test_server_with_windows(bridge, timeout, log_sink, windows_provider)
    }

    #[test]
    fn positive_routes_return_200_with_expected_payload() {
        let bridge = Arc::new(DevTestBridge::new());
        let bridge_reply = Arc::clone(&bridge);
        bridge.set_emitter(Arc::new(move |_event, payload| {
            let id = payload["id"].as_str().unwrap().to_string();
            let op = payload["op"].as_str().unwrap().to_string();
            let args = payload["args"].clone();
            let b = Arc::clone(&bridge_reply);
            thread::spawn(move || {
                let resp = match op.as_str() {
                    "status" => serde_json::json!({ "panel": { "activeTab": "claude" } }),
                    "query" => serde_json::json!({
                        "found": true,
                        "count": 1,
                        "items": [{
                            "testId": "claude-input",
                            "role": "textbox",
                            "text": "",
                            "enabled": true,
                            "visible": true
                        }]
                    }),
                    "click" => serde_json::json!({ "ok": true, "target": args["target"] }),
                    "set-value" => serde_json::json!({ "ok": true }),
                    "get-value" => serde_json::json!({ "value": "hello-bat", "redacted": false }),
                    _ => serde_json::json!({}),
                };
                b.report(&id, true, resp);
            });
            Ok(())
        }));
        bridge.report(READY_REPORT_ID, true, serde_json::json!({}));

        let (handle, token) = start_test_server(bridge, Duration::from_secs(2), None);
        let port = handle.port();

        let (status, body) = send_http(port, &token, "GET", "/v1/status", None);
        assert_eq!(status, 200);
        assert_eq!(body["windows"][0]["label"], serde_json::json!("main"));
        assert_eq!(body["windows"][0]["focused"], serde_json::json!(true));
        assert_eq!(body["panel"]["activeTab"], serde_json::json!("claude"));

        let (status, body) = send_http(
            port,
            &token,
            "POST",
            "/v1/query",
            Some(r#"{"selector":"[data-testid='claude-input']"}"#),
        );
        assert_eq!(status, 200);
        assert_eq!(body["found"], serde_json::json!(true));
        assert_eq!(body["count"], serde_json::json!(1));

        let (status, body) = send_http(
            port,
            &token,
            "POST",
            "/v1/click",
            Some(r#"{"target":"settings_open"}"#),
        );
        assert_eq!(status, 200);
        assert_eq!(body["ok"], serde_json::json!(true));

        let (status, body) = send_http(
            port,
            &token,
            "POST",
            "/v1/set-value",
            Some(r#"{"target":"claude-input","value":"hello-bat"}"#),
        );
        assert_eq!(status, 200);
        assert_eq!(body["ok"], serde_json::json!(true));

        let (status, body) = send_http(
            port,
            &token,
            "POST",
            "/v1/get-value",
            Some(r#"{"target":"claude-input"}"#),
        );
        assert_eq!(status, 200);
        assert_eq!(
            body,
            serde_json::json!({ "value": "hello-bat", "redacted": false })
        );

        handle.shutdown();
    }

    #[test]
    fn bridge_timeout_returns_504() {
        let bridge = Arc::new(DevTestBridge::with_emitter(Arc::new(|_, _| Ok(()))));
        bridge.set_ready(true);

        let (handle, token) = start_test_server(bridge, Duration::from_millis(80), None);
        let (status, body) = send_http(
            handle.port(),
            &token,
            "POST",
            "/v1/click",
            Some(r#"{"target":"settings_open"}"#),
        );
        assert_eq!(status, 504);
        assert_eq!(body, serde_json::json!({ "error": "bridge_timeout" }));

        handle.shutdown();
    }

    #[test]
    fn bridge_unavailable_returns_503() {
        let bridge = Arc::new(DevTestBridge::with_emitter(Arc::new(|_, _| Ok(()))));
        assert!(!bridge.is_ready());

        let (handle, token) = start_test_server(bridge, Duration::from_secs(1), None);
        let (status, body) = send_http(
            handle.port(),
            &token,
            "POST",
            "/v1/query",
            Some(r##"{"selector":"#root"}"##),
        );
        assert_eq!(status, 503);
        assert_eq!(body, serde_json::json!({ "error": "bridge_unavailable" }));

        handle.shutdown();
    }

    #[test]
    fn sensitive_get_value_is_redacted_and_never_logged_in_plaintext() {
        let secret = "bat_secret_token_do_not_leak_98765";
        let bridge = Arc::new(DevTestBridge::new());
        let bridge_reply = Arc::clone(&bridge);
        bridge.set_emitter(Arc::new(move |_event, payload| {
            let id = payload["id"].as_str().unwrap().to_string();
            let target = payload["args"]["target"].as_str().unwrap().to_string();
            let b = Arc::clone(&bridge_reply);
            thread::spawn(move || {
                let resp = if target == "custom_secret_input" {
                    serde_json::json!({ "value": secret, "sensitive": true })
                } else {
                    serde_json::json!({ "value": secret })
                };
                b.report(&id, true, resp);
            });
            Ok(())
        }));
        bridge.set_ready(true);

        let logs = Arc::new(Mutex::new(Vec::<String>::new()));
        let logs_sink = Arc::clone(&logs);
        let (handle, token) = start_test_server(
            bridge,
            Duration::from_secs(2),
            Some(Arc::new(move |msg: &str| {
                logs_sink.lock().unwrap().push(msg.to_string());
            })),
        );

        for target in [
            "settings_token_field",
            "settings_fingerprint_field",
            "custom_secret_input",
        ] {
            let req_body = serde_json::json!({ "target": target }).to_string();
            let (status, body) = send_http(
                handle.port(),
                &token,
                "POST",
                "/v1/get-value",
                Some(&req_body),
            );
            assert_eq!(status, 200);
            assert_eq!(
                body,
                serde_json::json!({ "redacted": true, "value": "***" })
            );
        }

        let captured = logs.lock().unwrap();
        assert!(
            captured.iter().all(|line| !line.contains(secret)),
            "logs must never contain sensitive plaintext: {captured:?}"
        );

        handle.shutdown();
    }

    #[test]
    fn malformed_json_and_missing_required_fields_return_400() {
        let bridge = Arc::new(DevTestBridge::with_emitter(Arc::new(|_, _| Ok(()))));
        bridge.set_ready(true);

        let (handle, token) = start_test_server(bridge, Duration::from_secs(1), None);
        let port = handle.port();

        let cases = [
            ("/v1/query", "{not-valid-json"),
            ("/v1/query", "{}"),
            ("/v1/click", "{}"),
            ("/v1/set-value", r#"{"target":"claude-input"}"#),
            ("/v1/set-value", r#"{"value":"only-value"}"#),
            ("/v1/get-value", "{}"),
        ];

        for (path, body) in cases {
            let (status, json) = send_http(port, &token, "POST", path, Some(body));
            assert_eq!(
                status, 400,
                "expected 400 for {path} with body {body}, got {status} ({json})"
            );
            assert_eq!(json["error"], serde_json::json!("bad_request"));
        }

        handle.shutdown();
    }

    #[test]
    fn routes_forward_exact_args_and_map_emit_and_frontend_errors() {
        let seen_calls: Arc<Mutex<Vec<(String, Value)>>> = Arc::new(Mutex::new(Vec::new()));
        let seen_for_emit = Arc::clone(&seen_calls);
        let bridge = Arc::new(DevTestBridge::new());
        let bridge_reply = Arc::clone(&bridge);
        bridge.set_emitter(Arc::new(move |_event, payload| {
            let id = payload["id"].as_str().unwrap().to_string();
            let op = payload["op"].as_str().unwrap().to_string();
            let args = payload["args"].clone();
            seen_for_emit.lock().unwrap().push((op.clone(), args.clone()));
            let b = Arc::clone(&bridge_reply);
            thread::spawn(move || {
                if args.get("target").and_then(Value::as_str) == Some("unknown_target") {
                    b.report(
                        &id,
                        false,
                        serde_json::json!({ "ok": false, "error": "unknown_target" }),
                    );
                } else if args.get("target").and_then(Value::as_str) == Some("failing_target") {
                    b.report(
                        &id,
                        false,
                        serde_json::json!({ "ok": false, "error": "handler_threw" }),
                    );
                } else {
                    b.report(&id, true, serde_json::json!({ "ok": true }));
                }
            });
            Ok(())
        }));
        bridge.set_ready(true);

        let (handle, token) = start_test_server(bridge, Duration::from_secs(1), None);
        let port = handle.port();

        let (status, _) = send_http(
            port,
            &token,
            "POST",
            "/v1/query",
            Some(r#"{"selector":"[data-testid='profiles-url-input']"}"#),
        );
        assert_eq!(status, 200);

        let (status, _) = send_http(
            port,
            &token,
            "POST",
            "/v1/set-value",
            Some(r#"{"target":"claude-input","value":"exact-payload"}"#),
        );
        assert_eq!(status, 200);

        let (status, body) = send_http(
            port,
            &token,
            "POST",
            "/v1/click",
            Some(r#"{"target":"unknown_target"}"#),
        );
        assert_eq!(status, 400);
        assert_eq!(body["ok"], serde_json::json!(false));
        assert_eq!(body["error"], serde_json::json!("unknown_target"));

        let (status, body) = send_http(
            port,
            &token,
            "POST",
            "/v1/click",
            Some(r#"{"target":"failing_target"}"#),
        );
        assert_eq!(status, 502);
        assert_eq!(body["ok"], serde_json::json!(false));
        assert_eq!(body["error"], serde_json::json!("handler_threw"));

        let calls = seen_calls.lock().unwrap();
        assert_eq!(
            calls[0],
            (
                "query".to_string(),
                serde_json::json!({ "selector": "[data-testid='profiles-url-input']" })
            )
        );
        assert_eq!(
            calls[1],
            (
                "set-value".to_string(),
                serde_json::json!({ "target": "claude-input", "value": "exact-payload" })
            )
        );
        handle.shutdown();

        // Emit failure path must return 503 with emit error details.
        let failing_bridge = Arc::new(DevTestBridge::with_emitter(Arc::new(|_, _| {
            Err("target window 'main' not found".to_string())
        })));
        failing_bridge.set_ready(true);
        let (handle2, token2) = start_test_server(failing_bridge, Duration::from_secs(1), None);
        let (status, body) = send_http(
            handle2.port(),
            &token2,
            "POST",
            "/v1/click",
            Some(r#"{"target":"claude-send"}"#),
        );
        assert_eq!(status, 502);
        assert_eq!(body["error"], serde_json::json!("bridge_emit_failed"));
        assert_eq!(
            body["message"],
            serde_json::json!("target window 'main' not found")
        );
        handle2.shutdown();
    }

    #[test]
    fn query_accepts_selector_or_target_and_rejects_empty_object() {
        let seen_args: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
        let seen_for_emit = Arc::clone(&seen_args);
        let bridge = Arc::new(DevTestBridge::new());
        let bridge_reply = Arc::clone(&bridge);
        bridge.set_emitter(Arc::new(move |_event, payload| {
            let id = payload["id"].as_str().unwrap().to_string();
            let args = payload["args"].clone();
            seen_for_emit.lock().unwrap().push(args.clone());
            let b = Arc::clone(&bridge_reply);
            thread::spawn(move || {
                b.report(
                    &id,
                    true,
                    serde_json::json!({
                        "found": true,
                        "count": 1,
                        "items": [{ "testId": "add-menu-claude-agent" }],
                        "echoArgs": args,
                    }),
                );
            });
            Ok(())
        }));
        bridge.set_ready(true);

        let (handle, token) = start_test_server(bridge, Duration::from_secs(1), None);
        let port = handle.port();

        let (status, body) = send_http(
            port,
            &token,
            "POST",
            "/v1/query",
            Some(r#"{"selector":"[data-testid='sidebar-settings']"}"#),
        );
        assert_eq!(status, 200);
        assert_eq!(body["found"], serde_json::json!(true));
        assert_eq!(
            body["echoArgs"],
            serde_json::json!({ "selector": "[data-testid='sidebar-settings']" })
        );

        let (status, body) = send_http(
            port,
            &token,
            "POST",
            "/v1/query",
            Some(r#"{"target":"add_menu_claude_agent"}"#),
        );
        assert_eq!(status, 200);
        assert_eq!(body["found"], serde_json::json!(true));
        assert_eq!(
            body["echoArgs"],
            serde_json::json!({ "target": "add_menu_claude_agent" })
        );

        let (status, body) = send_http(port, &token, "POST", "/v1/query", Some("{}"));
        assert_eq!(status, 400);
        assert_eq!(body["error"], serde_json::json!("bad_request"));

        let (status, body) = send_http(
            port,
            &token,
            "POST",
            "/v1/query",
            Some(r#"{"selector":"   ","target":""}"#),
        );
        assert_eq!(status, 400);
        assert_eq!(body["error"], serde_json::json!("bad_request"));

        let recorded = seen_args.lock().unwrap();
        assert_eq!(recorded.len(), 2);

        handle.shutdown();
    }

    #[test]
    fn multi_window_routing_status_and_validation_work_end_to_end() {
        let seen_routes: Arc<Mutex<Vec<(String, String)>>> = Arc::new(Mutex::new(Vec::new()));
        let seen_for_emit = Arc::clone(&seen_routes);
        let bridge = Arc::new(DevTestBridge::new());
        let bridge_reply = Arc::clone(&bridge);

        bridge.set_emitter(Arc::new(move |window_label, payload| {
            let id = payload["id"].as_str().unwrap().to_string();
            let op = payload["op"].as_str().unwrap().to_string();
            let win = window_label.to_string();
            seen_for_emit.lock().unwrap().push((win.clone(), op.clone()));
            let b = Arc::clone(&bridge_reply);
            thread::spawn(move || {
                let resp = match op.as_str() {
                    "status" => serde_json::json!({ "panel": { "window": win } }),
                    "query" => serde_json::json!({ "found": true, "count": 1, "items": [], "window": win }),
                    "click" => serde_json::json!({ "ok": true, "window": win }),
                    "set-value" => serde_json::json!({ "ok": true, "window": win }),
                    "get-value" => serde_json::json!({ "value": format!("val-{win}"), "redacted": false }),
                    _ => serde_json::json!({}),
                };
                b.report_from_window(&win, &id, true, resp);
            });
            Ok(())
        }));

        bridge.mark_ready("main");
        bridge.mark_ready("win-2");

        let windows_list = Arc::new(Mutex::new(vec![
            ("main".to_string(), Some("Main Win".to_string()), true),
            ("win-2".to_string(), Some("Secondary Win".to_string()), false),
            ("win-unready".to_string(), Some("Loading Win".to_string()), false),
        ]));
        let windows_for_provider = Arc::clone(&windows_list);
        let bridge_for_provider = Arc::clone(&bridge);
        let windows_provider: WindowStatusProvider = Arc::new(move || {
            windows_for_provider
                .lock()
                .unwrap()
                .iter()
                .map(|(label, title, focused)| WindowStatus {
                    label: label.clone(),
                    title: title.clone(),
                    focused: *focused,
                    bridge_ready: bridge_for_provider.is_window_ready(label),
                })
                .collect()
        });

        let (handle, token) =
            start_test_server_with_windows(bridge, Duration::from_secs(2), None, windows_provider);
        let port = handle.port();

        // GET /v1/status?window=win-2 routes to win-2 and includes title + bridgeReady
        let (status, body) = send_http(port, &token, "GET", "/v1/status?window=win-2", None);
        assert_eq!(status, 200);
        assert_eq!(body["panel"]["window"], serde_json::json!("win-2"));
        assert_eq!(body["windows"][1]["label"], serde_json::json!("win-2"));
        assert_eq!(body["windows"][1]["title"], serde_json::json!("Secondary Win"));
        assert_eq!(body["windows"][1]["bridgeReady"], serde_json::json!(true));
        assert_eq!(body["windows"][2]["label"], serde_json::json!("win-unready"));
        assert_eq!(body["windows"][2]["bridgeReady"], serde_json::json!(false));

        // Empty query param -> 400
        let (status, body) = send_http(port, &token, "GET", "/v1/status?window=", None);
        assert_eq!(status, 400);
        assert_eq!(body["error"], serde_json::json!("bad_request"));

        // Missing window -> 404
        let (status, body) = send_http(port, &token, "GET", "/v1/status?window=win-missing", None);
        assert_eq!(status, 404);
        assert_eq!(body["error"], serde_json::json!("window_not_found"));

        // Unready existing window -> 503
        let (status, body) = send_http(port, &token, "GET", "/v1/status?window=win-unready", None);
        assert_eq!(status, 503);
        assert_eq!(body["error"], serde_json::json!("bridge_unavailable"));

        // POST routes with explicit window="win-2"
        for (path, payload) in [
            ("/v1/query", r#"{"window":"win-2","target":"claude-input"}"#),
            ("/v1/click", r#"{"window":"win-2","target":"settings_open"}"#),
            ("/v1/set-value", r#"{"window":"win-2","target":"claude-input","value":"abc"}"#),
            ("/v1/get-value", r#"{"window":"win-2","target":"claude-input"}"#),
        ] {
            let (status, body) = send_http(port, &token, "POST", path, Some(payload));
            assert_eq!(status, 200, "expected 200 for {path}, got {status} ({body})");
        }

        // Invalid window types/empty string -> 400
        for bad_body in [
            r#"{"window":"","target":"settings_open"}"#,
            r#"{"window":123,"target":"settings_open"}"#,
        ] {
            let (status, body) = send_http(port, &token, "POST", "/v1/click", Some(bad_body));
            assert_eq!(status, 400);
            assert_eq!(body["error"], serde_json::json!("bad_request"));
        }

        // Missing window on POST -> 404; unready window on POST -> 503
        let (status, body) = send_http(
            port,
            &token,
            "POST",
            "/v1/click",
            Some(r#"{"window":"win-missing","target":"settings_open"}"#),
        );
        assert_eq!(status, 404);
        assert_eq!(body["error"], serde_json::json!("window_not_found"));

        let (status, body) = send_http(
            port,
            &token,
            "POST",
            "/v1/click",
            Some(r#"{"window":"win-unready","target":"settings_open"}"#),
        );
        assert_eq!(status, 503);
        assert_eq!(body["error"], serde_json::json!("bridge_unavailable"));

        let recorded = seen_routes.lock().unwrap();
        assert_eq!(
            *recorded,
            vec![
                ("win-2".to_string(), "status".to_string()),
                ("win-2".to_string(), "query".to_string()),
                ("win-2".to_string(), "click".to_string()),
                ("win-2".to_string(), "set-value".to_string()),
                ("win-2".to_string(), "get-value".to_string()),
            ]
        );

        handle.shutdown();
    }
}
