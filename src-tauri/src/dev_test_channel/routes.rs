//! HTTP contract routes for the dev-only test channel.

use crate::dev_test_channel::bridge::{BridgeError, BridgeReply, DevTestBridge};
use crate::dev_test_channel::redact::redact_value_response;
use crate::dev_test_channel::server::{HttpRequest, HttpResponse, RouteHandler};
use crate::remote_server::RemoteConnectionInfo;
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
pub type RemoteAccessProvider = Arc<dyn Fn() -> Option<RemoteConnectionInfo> + Send + Sync>;
pub type RouteLogSink = Arc<dyn Fn(&str) + Send + Sync>;

pub struct RouteContext {
    pub bridge: Arc<DevTestBridge>,
    pub windows_provider: WindowStatusProvider,
    pub remote_access_provider: Option<RemoteAccessProvider>,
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

fn optional_string_field<'a>(
    obj: &'a Map<String, Value>,
    field: &str,
) -> Result<Option<&'a str>, HttpResponse> {
    match obj.get(field) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(val)) => {
            if val.trim().is_empty() {
                Ok(None)
            } else {
                Ok(Some(val.as_str()))
            }
        }
        Some(_) => Err(HttpResponse::bad_request(&format!(
            "invalid non-string field: {field}"
        ))),
    }
}

fn optional_strict_non_empty_str<'a>(
    obj: &'a Map<String, Value>,
    field: &str,
) -> Result<Option<&'a str>, HttpResponse> {
    match obj.get(field) {
        None => Ok(None),
        Some(Value::String(val)) if !val.is_empty() => Ok(Some(val.as_str())),
        Some(Value::String(_)) => Err(HttpResponse::bad_request(&format!(
            "empty string field: {field}"
        ))),
        Some(_) => Err(HttpResponse::bad_request(&format!(
            "invalid non-string field: {field}"
        ))),
    }
}

fn optional_non_negative_int(
    obj: &Map<String, Value>,
    field: &str,
) -> Result<Option<u64>, HttpResponse> {
    match obj.get(field) {
        None => Ok(None),
        Some(Value::Number(num)) => match num.as_u64() {
            Some(val) => Ok(Some(val)),
            None => Err(HttpResponse::bad_request(&format!(
                "invalid non-negative integer field: {field}"
            ))),
        },
        Some(_) => Err(HttpResponse::bad_request(&format!(
            "invalid non-negative integer field: {field}"
        ))),
    }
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

fn map_window_bridge_error(
    ctx: &RouteContext,
    window_label: &str,
    err: BridgeError,
) -> HttpResponse {
    match err {
        BridgeError::EmitFailed(ref msg) if msg == "window_not_found" => {
            window_not_found_response(window_label)
        }
        BridgeError::EmitFailed(_) | BridgeError::Unavailable | BridgeError::NotReady => {
            let windows = (ctx.windows_provider)();
            if !windows.iter().any(|w| w.label == window_label) {
                window_not_found_response(window_label)
            } else if matches!(err, BridgeError::EmitFailed(_))
                && ctx.bridge.is_window_ready(window_label)
            {
                map_bridge_error(err)
            } else {
                map_bridge_error(BridgeError::NotReady)
            }
        }
        other => map_bridge_error(other),
    }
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

fn optional_window_from_query(req: &HttpRequest) -> Result<Option<String>, HttpResponse> {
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
    Ok(selected)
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
        .or_else(|| body.get("code").and_then(Value::as_str))
        .unwrap_or("bridge_error")
        .to_string();
    body.entry("error".to_string())
        .or_insert_with(|| Value::String(err_code.clone()));

    let (status, reason) = match err_code.as_str() {
        "unknown_target" | "invalid_target" | "bad_request" | "ambiguous" | "invalid_args" => {
            (400, "Bad Request")
        }
        e if e.starts_with("ambiguous_target") => (400, "Bad Request"),
        "not_found" | "element_not_found" => (404, "Not Found"),
        _ => (502, "Bad Gateway"),
    };
    HttpResponse::json(status, reason, &Value::Object(body))
}

fn handle_status(ctx: &RouteContext, req: &HttpRequest) -> HttpResponse {
    let explicit_window = match optional_window_from_query(req) {
        Ok(label) => label,
        Err(resp) => return resp,
    };
    if let Some(window_label) = explicit_window {
        if let Err(resp) = ensure_window_exists(ctx, &window_label) {
            return resp;
        }
        return match ctx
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
            Err(err) => map_window_bridge_error(ctx, &window_label, err),
        };
    }

    // General GET /v1/status (no ?window=): return main's panel when main is live & ready,
    // or enumerate live windows with panel=null when main is closed/reloading while another window is ready.
    let windows = (ctx.windows_provider)();
    let main_present = windows.iter().any(|w| w.label == "main");
    if main_present && ctx.bridge.is_window_ready("main") {
        return match ctx
            .bridge
            .send_request_to("main", "status", json!({}), Some(ctx.timeout))
        {
            Ok(reply) if reply.ok => {
                let latest_windows = (ctx.windows_provider)();
                let panel = reply
                    .payload
                    .get("panel")
                    .cloned()
                    .unwrap_or(reply.payload);
                HttpResponse::json(
                    200,
                    "OK",
                    &json!({
                        "windows": latest_windows,
                        "panel": panel,
                    }),
                )
            }
            Ok(reply) => map_remote_failure(reply),
            Err(err @ (BridgeError::NotReady | BridgeError::Unavailable | BridgeError::EmitFailed(_))) => {
                let latest_windows = (ctx.windows_provider)();
                let main_gone_or_unready = !latest_windows
                    .iter()
                    .any(|w| w.label == "main" && w.bridge_ready);
                if (matches!(err, BridgeError::NotReady | BridgeError::Unavailable)
                    || main_gone_or_unready)
                    && (latest_windows.iter().any(|w| w.bridge_ready) || ctx.bridge.is_ready())
                {
                    HttpResponse::json(
                        200,
                        "OK",
                        &json!({
                            "windows": latest_windows,
                            "panel": Value::Null,
                        }),
                    )
                } else {
                    map_bridge_error(err)
                }
            }
            Err(err) => map_bridge_error(err),
        };
    }

    if windows.iter().any(|w| w.bridge_ready) || ctx.bridge.is_ready() {
        return HttpResponse::json(
            200,
            "OK",
            &json!({
                "windows": windows,
                "panel": Value::Null,
            }),
        );
    }

    map_bridge_error(BridgeError::NotReady)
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
        Err(err) => map_window_bridge_error(ctx, window_label, err),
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
    let target = match optional_string_field(&obj, "target") {
        Ok(val) => val,
        Err(resp) => return resp,
    };
    let selector = match optional_string_field(&obj, "selector") {
        Ok(val) => val,
        Err(resp) => return resp,
    };
    if target.is_none() && selector.is_none() {
        return HttpResponse::bad_request(
            "missing or empty required string field: target or selector",
        );
    }
    let text = match optional_strict_non_empty_str(&obj, "text") {
        Ok(val) => val,
        Err(resp) => return resp,
    };
    let nth = match optional_non_negative_int(&obj, "nth") {
        Ok(val) => val,
        Err(resp) => return resp,
    };
    if let Err(resp) = ensure_window_exists(ctx, window_label) {
        return resp;
    }

    let mut args = Map::new();
    if let Some(tgt) = target {
        args.insert("target".to_string(), Value::String(tgt.to_string()));
    }
    if let Some(sel) = selector {
        args.insert("selector".to_string(), Value::String(sel.to_string()));
    }
    if let Some(t) = text {
        args.insert("text".to_string(), Value::String(t.to_string()));
    }
    if let Some(n) = nth {
        args.insert("nth".to_string(), Value::Number(n.into()));
    }

    // Never log raw text or selector values.
    let target_desc = target.unwrap_or("[none]");
    ctx.log(&format!(
        "bridge op=click window={window_label} target={target_desc} has_selector={} has_text={} has_nth={}",
        selector.is_some(),
        text.is_some(),
        nth.is_some(),
    ));
    match ctx.bridge.send_request_to(
        window_label,
        "click",
        Value::Object(args),
        Some(ctx.timeout),
    ) {
        Ok(reply) if reply.ok => HttpResponse::json(200, "OK", &reply.payload),
        Ok(reply) => map_remote_failure(reply),
        Err(err) => map_window_bridge_error(ctx, window_label, err),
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
        Err(err) => map_window_bridge_error(ctx, window_label, err),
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
        Err(err) => map_window_bridge_error(ctx, window_label, err),
    }
}

fn percent_encode_query_value(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char);
            }
            _ => {
                out.push('%');
                const HEX: &[u8; 16] = b"0123456789ABCDEF";
                out.push(HEX[(byte >> 4) as usize] as char);
                out.push(HEX[(byte & 0x0f) as usize] as char);
            }
        }
    }
    out
}

fn build_remote_connection_url(info: &RemoteConnectionInfo) -> String {
    let raw_host = match info.bound_host.trim() {
        "" | "0.0.0.0" | "::" => "127.0.0.1",
        other => other,
    };
    let formatted_host = if raw_host.contains(':') && !raw_host.starts_with('[') {
        format!("[{raw_host}]")
    } else {
        raw_host.to_string()
    };
    format!(
        "wss://{formatted_host}:{}?token={}&fp={}",
        info.port,
        percent_encode_query_value(&info.token),
        percent_encode_query_value(&info.fingerprint),
    )
}

fn handle_remote_access_handoff(ctx: &RouteContext) -> HttpResponse {
    let info = ctx
        .remote_access_provider
        .as_ref()
        .and_then(|provider| provider());
    match info {
        Some(info) => {
            let connection_url = build_remote_connection_url(&info);
            HttpResponse::json(
                200,
                "OK",
                &json!({
                    "running": true,
                    "port": info.port,
                    "token": info.token,
                    "fingerprint": info.fingerprint,
                    "connectionUrl": connection_url,
                }),
            )
            .with_header("Cache-Control", "no-store")
        }
        None => HttpResponse::json(
            503,
            "Service Unavailable",
            &json!({
                "error": "remote_server_not_running",
                "message": "remote access server is not running",
            }),
        )
        .with_header("Cache-Control", "no-store"),
    }
}

pub fn build_route_handler(ctx: RouteContext) -> RouteHandler {
    let ctx = Arc::new(ctx);
    Arc::new(move |req: &HttpRequest| -> Option<HttpResponse> {
        match (req.method.as_str(), req.path.as_str()) {
            ("GET", "/v1/status") => Some(handle_status(&ctx, req)),
            ("GET", "/v1/remote-access-handoff") => Some(handle_remote_access_handoff(&ctx)),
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

    fn send_http_full(
        port: u16,
        token: Option<&str>,
        method: &str,
        path: &str,
        body: Option<&str>,
    ) -> (u16, std::collections::HashMap<String, String>, serde_json::Value) {
        let payload = body.unwrap_or("");
        let auth_line = match token {
            Some(tok) => format!("Authorization: Bearer {tok}\r\n"),
            None => String::new(),
        };
        let req = format!(
            "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1\r\n{auth_line}Content-Type: application/json\r\nContent-Length: {}\r\n\r\n{payload}",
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
        let (raw_head, raw_body) = text.split_once("\r\n\r\n").unwrap_or((text.as_ref(), "{}"));
        let mut lines = raw_head.split("\r\n");
        let status = lines
            .next()
            .and_then(|l| l.split_whitespace().nth(1))
            .and_then(|c| c.parse::<u16>().ok())
            .unwrap_or(0);
        let mut headers = std::collections::HashMap::new();
        for line in lines {
            if let Some((k, v)) = line.split_once(':') {
                headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
            }
        }
        let json = serde_json::from_str(raw_body).unwrap_or_else(|_| serde_json::json!({}));
        (status, headers, json)
    }

    fn send_http(
        port: u16,
        token: &str,
        method: &str,
        path: &str,
        body: Option<&str>,
    ) -> (u16, serde_json::Value) {
        let (status, _, json) = send_http_full(port, Some(token), method, path, body);
        (status, json)
    }

    fn start_test_server_with_providers(
        bridge: Arc<DevTestBridge>,
        timeout: Duration,
        log_sink: Option<RouteLogSink>,
        windows_provider: WindowStatusProvider,
        remote_access_provider: Option<RemoteAccessProvider>,
    ) -> (crate::dev_test_channel::server::ServerHandle, String) {
        let token = generate_token();
        let handler = build_route_handler(RouteContext {
            bridge: Arc::clone(&bridge),
            windows_provider,
            remote_access_provider,
            timeout,
            log_sink,
        });
        let mut config = ServerConfig::new(token.clone(), bridge.bridge_ready_flag());
        config.route_handler = Some(handler);
        let handle = start_server(config).expect("start test server");
        (handle, token)
    }

    fn start_test_server_with_windows(
        bridge: Arc<DevTestBridge>,
        timeout: Duration,
        log_sink: Option<RouteLogSink>,
        windows_provider: WindowStatusProvider,
    ) -> (crate::dev_test_channel::server::ServerHandle, String) {
        start_test_server_with_providers(bridge, timeout, log_sink, windows_provider, None)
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

    #[test]
    fn general_status_enumerates_live_secondary_windows_when_main_unready_or_closed() {
        let bridge = Arc::new(DevTestBridge::new());
        let bridge_reply = Arc::clone(&bridge);

        bridge.set_emitter(Arc::new(move |window_label, payload| {
            let id = payload["id"].as_str().unwrap().to_string();
            let win = window_label.to_string();
            let b = Arc::clone(&bridge_reply);
            thread::spawn(move || {
                b.report_from_window(
                    &win,
                    &id,
                    true,
                    serde_json::json!({ "panel": { "window": win } }),
                );
            });
            Ok(())
        }));

        bridge.mark_ready("main");
        bridge.mark_ready("win-2");

        let windows_list = Arc::new(Mutex::new(vec![
            ("main".to_string(), Some("Main Win".to_string()), true),
            ("win-2".to_string(), Some("Secondary Win".to_string()), false),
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

        let (handle, token) = start_test_server_with_windows(
            Arc::clone(&bridge),
            Duration::from_secs(2),
            None,
            windows_provider,
        );
        let port = handle.port();

        // 1) main reloading (unready) while win-2 is ready
        bridge.mark_window_reloading("main");
        let (status, body) = send_http(port, &token, "GET", "/v1/status", None);
        assert_eq!(status, 200);
        assert_eq!(body["panel"], Value::Null);
        assert_eq!(body["windows"][0]["label"], serde_json::json!("main"));
        assert_eq!(body["windows"][0]["bridgeReady"], serde_json::json!(false));
        assert_eq!(body["windows"][1]["label"], serde_json::json!("win-2"));
        assert_eq!(body["windows"][1]["bridgeReady"], serde_json::json!(true));

        let (status, body) = send_http(port, &token, "GET", "/v1/status?window=main", None);
        assert_eq!(status, 503);
        assert_eq!(body["error"], serde_json::json!("bridge_unavailable"));

        let (status, body) = send_http(port, &token, "GET", "/v1/status?window=win-2", None);
        assert_eq!(status, 200);
        assert_eq!(body["panel"]["window"], serde_json::json!("win-2"));

        // 2) main closed/removed while win-2 is still alive & ready
        bridge.mark_window_closed("main");
        windows_list.lock().unwrap().retain(|(label, _, _)| label != "main");

        let (status, body) = send_http(port, &token, "GET", "/v1/status", None);
        assert_eq!(status, 200);
        assert_eq!(body["panel"], Value::Null);
        assert_eq!(body["windows"].as_array().unwrap().len(), 1);
        assert_eq!(body["windows"][0]["label"], serde_json::json!("win-2"));
        assert_eq!(body["windows"][0]["bridgeReady"], serde_json::json!(true));

        let (status, body) = send_http(port, &token, "GET", "/v1/status?window=main", None);
        assert_eq!(status, 404);
        assert_eq!(body["error"], serde_json::json!("window_not_found"));

        let (status, body) = send_http(port, &token, "GET", "/v1/status?window=win-2", None);
        assert_eq!(status, 200);
        assert_eq!(body["panel"]["window"], serde_json::json!("win-2"));

        handle.shutdown();
    }

    #[test]
    fn general_status_recovers_when_main_reloads_or_closes_mid_flight() {
        let bridge = Arc::new(DevTestBridge::new());
        let windows_list = Arc::new(Mutex::new(vec![
            ("main".to_string(), Some("Main Win".to_string()), true),
            ("win-2".to_string(), Some("Secondary Win".to_string()), false),
        ]));
        let mode = Arc::new(Mutex::new("reload"));
        let bridge_for_emit = Arc::clone(&bridge);
        let windows_for_emit = Arc::clone(&windows_list);
        let mode_for_emit = Arc::clone(&mode);

        bridge.set_emitter(Arc::new(move |window_label, payload| {
            let id = payload["id"].as_str().unwrap().to_string();
            let win = window_label.to_string();
            let b = Arc::clone(&bridge_for_emit);
            let wl = Arc::clone(&windows_for_emit);
            let m = *mode_for_emit.lock().unwrap();
            if win == "main" && m == "emit_failed_closed" {
                wl.lock().unwrap().retain(|(label, _, _)| label != "main");
                return Err("window_not_found".to_string());
            }
            thread::spawn(move || {
                if win == "main" {
                    match m {
                        "reload" => {
                            b.mark_window_reloading("main");
                        }
                        "close" => {
                            wl.lock().unwrap().retain(|(label, _, _)| label != "main");
                            b.mark_window_closed("main");
                        }
                        _ => {}
                    }
                } else {
                    b.report_from_window(
                        &win,
                        &id,
                        true,
                        serde_json::json!({ "panel": { "window": win } }),
                    );
                }
            });
            Ok(())
        }));

        bridge.mark_ready("main");
        bridge.mark_ready("win-2");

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

        let (handle, token) = start_test_server_with_windows(
            Arc::clone(&bridge),
            Duration::from_secs(2),
            None,
            windows_provider,
        );
        let port = handle.port();

        // 1) In-flight reload on main during general GET /v1/status -> 200 with win-2 ready & panel=null
        *mode.lock().unwrap() = "reload";
        let (status, body) = send_http(port, &token, "GET", "/v1/status", None);
        assert_eq!(status, 200);
        assert_eq!(body["panel"], Value::Null);
        assert_eq!(body["windows"][0]["label"], serde_json::json!("main"));
        assert_eq!(body["windows"][0]["bridgeReady"], serde_json::json!(false));
        assert_eq!(body["windows"][1]["label"], serde_json::json!("win-2"));
        assert_eq!(body["windows"][1]["bridgeReady"], serde_json::json!(true));

        // Explicit ?window=main still returns 503 bridge_unavailable
        let (status, body) = send_http(port, &token, "GET", "/v1/status?window=main", None);
        assert_eq!(status, 503);
        assert_eq!(body["error"], serde_json::json!("bridge_unavailable"));

        // 2) Re-ready main, then in-flight close on main during general GET /v1/status -> 200 listing win-2
        bridge.mark_ready("main");
        *mode.lock().unwrap() = "close";
        let (status, body) = send_http(port, &token, "GET", "/v1/status", None);
        assert_eq!(status, 200);
        assert_eq!(body["panel"], Value::Null);
        assert_eq!(body["windows"].as_array().unwrap().len(), 1);
        assert_eq!(body["windows"][0]["label"], serde_json::json!("win-2"));
        assert_eq!(body["windows"][0]["bridgeReady"], serde_json::json!(true));

        // Explicit ?window=main returns 404 window_not_found, ?window=win-2 returns 200
        let (status, body) = send_http(port, &token, "GET", "/v1/status?window=main", None);
        assert_eq!(status, 404);
        assert_eq!(body["error"], serde_json::json!("window_not_found"));

        let (status, body) = send_http(port, &token, "GET", "/v1/status?window=win-2", None);
        assert_eq!(status, 200);
        assert_eq!(body["panel"]["window"], serde_json::json!("win-2"));

        // 3) Re-add & re-ready main, then close main right at emit time (Err("window_not_found") -> EmitFailed)
        windows_list
            .lock()
            .unwrap()
            .insert(0, ("main".to_string(), Some("Main Win".to_string()), true));
        bridge.mark_ready("main");
        *mode.lock().unwrap() = "emit_failed_closed";
        let (status, body) = send_http(port, &token, "GET", "/v1/status", None);
        assert_eq!(status, 200);
        assert_eq!(body["panel"], Value::Null);
        assert_eq!(body["windows"].as_array().unwrap().len(), 1);
        assert_eq!(body["windows"][0]["label"], serde_json::json!("win-2"));
        assert_eq!(body["windows"][0]["bridgeReady"], serde_json::json!(true));

        let (status, body) = send_http(port, &token, "GET", "/v1/status?window=main", None);
        assert_eq!(status, 404);
        assert_eq!(body["error"], serde_json::json!("window_not_found"));

        handle.shutdown();
    }

    #[test]
    fn targeted_routes_map_mid_flight_emit_close_to_404_and_reload_to_503() {
        let bridge = Arc::new(DevTestBridge::new());
        let windows_list = Arc::new(Mutex::new(vec![
            ("main".to_string(), Some("Main Win".to_string()), true),
            ("win-2".to_string(), Some("Secondary Win".to_string()), false),
        ]));
        let mode = Arc::new(Mutex::new("emit_not_found"));
        let bridge_for_emit = Arc::clone(&bridge);
        let windows_for_emit = Arc::clone(&windows_list);
        let mode_for_emit = Arc::clone(&mode);

        bridge.set_emitter(Arc::new(move |window_label, _payload| {
            let win = window_label.to_string();
            let b = Arc::clone(&bridge_for_emit);
            let wl = Arc::clone(&windows_for_emit);
            let m = *mode_for_emit.lock().unwrap();
            if win == "win-2" && m == "emit_not_found" {
                wl.lock().unwrap().retain(|(label, _, _)| label != "win-2");
                return Err("window_not_found".to_string());
            }
            if win == "win-2" && m == "mid_reload" {
                thread::spawn(move || {
                    b.mark_window_reloading("win-2");
                });
                return Ok(());
            }
            Ok(())
        }));

        bridge.mark_ready("main");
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

        let (handle, token) = start_test_server_with_windows(
            Arc::clone(&bridge),
            Duration::from_secs(2),
            None,
            windows_provider,
        );
        let port = handle.port();

        let cases: [(&str, &str, Option<&str>); 5] = [
            ("GET", "/v1/status?window=win-2", None),
            ("POST", "/v1/query", Some(r#"{"window":"win-2","target":"sidebar_settings"}"#)),
            ("POST", "/v1/click", Some(r#"{"window":"win-2","target":"sidebar_settings"}"#)),
            ("POST", "/v1/set-value", Some(r#"{"window":"win-2","target":"profiles_name_input","value":"x"}"#)),
            ("POST", "/v1/get-value", Some(r#"{"window":"win-2","target":"profiles_name_input"}"#)),
        ];

        // 1) Window disappears right at emit time -> 404 window_not_found across all 5 targeted routes
        for (method, path, payload) in cases {
            {
                let mut wl = windows_list.lock().unwrap();
                if !wl.iter().any(|(l, _, _)| l == "win-2") {
                    wl.push(("win-2".to_string(), Some("Secondary Win".to_string()), false));
                }
            }
            bridge.mark_ready("win-2");
            *mode.lock().unwrap() = "emit_not_found";
            let (status, body) = send_http(port, &token, method, path, payload);
            assert_eq!(status, 404, "{method} {path} expected 404 on emit window_not_found, got {status} {body}");
            assert_eq!(body["error"], serde_json::json!("window_not_found"));
        }

        // 2) Window still exists but reloads mid-flight -> 503 bridge_unavailable across all 5 targeted routes
        for (method, path, payload) in cases {
            {
                let mut wl = windows_list.lock().unwrap();
                if !wl.iter().any(|(l, _, _)| l == "win-2") {
                    wl.push(("win-2".to_string(), Some("Secondary Win".to_string()), false));
                }
            }
            bridge.mark_ready("win-2");
            *mode.lock().unwrap() = "mid_reload";
            let (status, body) = send_http(port, &token, method, path, payload);
            assert_eq!(status, 503, "{method} {path} expected 503 on mid-flight reload, got {status} {body}");
            assert_eq!(body["error"], serde_json::json!("bridge_unavailable"));
        }

        handle.shutdown();
    }

    #[test]
    fn click_validation_precedence_and_bridge_error_mapping() {
        let seen_args: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
        let seen_for_emit = Arc::clone(&seen_args);
        let bridge = Arc::new(DevTestBridge::new());
        let bridge_reply = Arc::clone(&bridge);

        bridge.set_emitter(Arc::new(move |_win, payload| {
            let id = payload["id"].as_str().unwrap().to_string();
            let args = payload["args"].clone();
            seen_for_emit.lock().unwrap().push(args.clone());
            let b = Arc::clone(&bridge_reply);
            thread::spawn(move || {
                match args.get("target").and_then(Value::as_str) {
                    Some("missing_elem") => {
                        b.report(
                            &id,
                            false,
                            serde_json::json!({ "ok": false, "error": "not_found", "message": "not found" }),
                        );
                    }
                    Some("multi_elem") => {
                        b.report(
                            &id,
                            false,
                            serde_json::json!({ "ok": false, "error": "ambiguous", "message": "multiple matched" }),
                        );
                    }
                    Some("bad_elem") => {
                        b.report(
                            &id,
                            false,
                            serde_json::json!({ "ok": false, "error": "bad_request", "message": "bad args" }),
                        );
                    }
                    _ => {
                        b.report(&id, true, serde_json::json!({ "ok": true }));
                    }
                }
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
        let port = handle.port();

        // Missing or empty target/selector -> 400
        for bad_body in [
            r#"{}"#,
            r#"{"target":"","selector":"   "}"#,
            r#"{"target":123}"#,
            r#"{"selector":false}"#,
            r#"{"target":"settings_open","text":""}"#,
            r#"{"target":"settings_open","text":42}"#,
            r#"{"target":"settings_open","text":null}"#,
            r#"{"target":"settings_open","nth":-1}"#,
            r#"{"target":"settings_open","nth":1.5}"#,
            r#"{"target":"settings_open","nth":1.0}"#,
            r#"{"target":"settings_open","nth":true}"#,
            r#"{"target":"settings_open","nth":"0"}"#,
            r#"{"target":"settings_open","nth":null}"#,
        ] {
            let (status, body) = send_http(port, &token, "POST", "/v1/click", Some(bad_body));
            assert_eq!(
                status, 400,
                "expected 400 for {bad_body}, got {status} ({body})"
            );
            assert_eq!(body["error"], serde_json::json!("bad_request"));
        }

        // Valid selector + text + nth=0 forwards accurately (including whitespace-only non-empty text)
        let (status, body) = send_http(
            port,
            &token,
            "POST",
            "/v1/click",
            Some(r#"{"selector":"[data-thumbnail-id='t-1']","text":"Session 1","nth":0}"#),
        );
        assert_eq!(status, 200);
        assert_eq!(body["ok"], serde_json::json!(true));

        let (status, body) = send_http(
            port,
            &token,
            "POST",
            "/v1/click",
            Some(r#"{"target":"settings_open","text":" "}"#),
        );
        assert_eq!(status, 200);
        assert_eq!(body["ok"], serde_json::json!(true));

        // Both target and selector provided: forwards target (and selector)
        let (status, body) = send_http(
            port,
            &token,
            "POST",
            "/v1/click",
            Some(r#"{"target":"settings_open","selector":".ignored"}"#),
        );
        assert_eq!(status, 200);
        assert_eq!(body["ok"], serde_json::json!(true));

        // Bridge error mapping: not_found -> 404, ambiguous -> 400, bad_request -> 400
        let (status, body) = send_http(
            port,
            &token,
            "POST",
            "/v1/click",
            Some(r#"{"target":"missing_elem"}"#),
        );
        assert_eq!(status, 404);
        assert_eq!(body["error"], serde_json::json!("not_found"));

        let (status, body) = send_http(
            port,
            &token,
            "POST",
            "/v1/click",
            Some(r#"{"target":"multi_elem"}"#),
        );
        assert_eq!(status, 400);
        assert_eq!(body["error"], serde_json::json!("ambiguous"));

        let (status, body) = send_http(
            port,
            &token,
            "POST",
            "/v1/click",
            Some(r#"{"target":"bad_elem"}"#),
        );
        assert_eq!(status, 400);
        assert_eq!(body["error"], serde_json::json!("bad_request"));

        let recorded = seen_args.lock().unwrap();
        assert_eq!(
            recorded[0],
            serde_json::json!({
                "selector": "[data-thumbnail-id='t-1']",
                "text": "Session 1",
                "nth": 0,
            })
        );
        assert_eq!(recorded[1]["target"], serde_json::json!("settings_open"));

        // Logs must never contain raw text or selector values
        let captured = logs.lock().unwrap();
        assert!(captured.iter().all(|l| !l.contains("Session 1")));
        assert!(captured.iter().all(|l| !l.contains("t-1")));

        handle.shutdown();
    }

    #[test]
    fn remote_access_handoff_auth_states_rotation_headers_and_redaction() {
        let bridge = Arc::new(DevTestBridge::new());
        let bridge_reply = Arc::clone(&bridge);
        bridge.set_emitter(Arc::new(move |_win, payload| {
            let id = payload["id"].as_str().unwrap().to_string();
            let b = Arc::clone(&bridge_reply);
            thread::spawn(move || {
                b.report(
                    &id,
                    true,
                    serde_json::json!({ "value": "should_stay_redacted" }),
                );
            });
            Ok(())
        }));
        bridge.set_ready(true);

        let remote_info_slot: Arc<Mutex<Option<RemoteConnectionInfo>>> = Arc::new(Mutex::new(None));
        let remote_slot_for_provider = Arc::clone(&remote_info_slot);
        let remote_provider: RemoteAccessProvider =
            Arc::new(move || remote_slot_for_provider.lock().unwrap().clone());

        let windows_provider: WindowStatusProvider = Arc::new(move || {
            vec![WindowStatus {
                label: "main".to_string(),
                title: Some("Main".to_string()),
                focused: true,
                bridge_ready: true,
            }]
        });

        let logs = Arc::new(Mutex::new(Vec::<String>::new()));
        let logs_sink = Arc::clone(&logs);

        let (handle, token) = start_test_server_with_providers(
            bridge,
            Duration::from_secs(2),
            Some(Arc::new(move |msg: &str| {
                logs_sink.lock().unwrap().push(msg.to_string());
            })),
            windows_provider,
            Some(remote_provider),
        );
        let port = handle.port();

        // 1. Unauthenticated -> 401
        let (status, _, body) = send_http_full(port, None, "GET", "/v1/remote-access-handoff", None);
        assert_eq!(status, 401);
        assert_eq!(body["error"], serde_json::json!("unauthorized"));

        // 2. Remote server not running -> 503 with Cache-Control: no-store
        let (status, headers, body) = send_http_full(
            port,
            Some(&token),
            "GET",
            "/v1/remote-access-handoff",
            None,
        );
        assert_eq!(status, 503);
        assert_eq!(
            headers.get("cache-control").map(String::as_str),
            Some("no-store")
        );
        assert_eq!(body["error"], serde_json::json!("remote_server_not_running"));

        // 3. Running -> 200 with Cache-Control: no-store & connectionUrl
        let first_secret = "tok_first_secret_111";
        let fp = "AA:BB:CC:DD";
        *remote_info_slot.lock().unwrap() = Some(RemoteConnectionInfo {
            port: 19876,
            token: first_secret.to_string(),
            fingerprint: fp.to_string(),
            bound_host: "127.0.0.1".to_string(),
        });
        let (status, headers, body) = send_http_full(
            port,
            Some(&token),
            "GET",
            "/v1/remote-access-handoff",
            None,
        );
        assert_eq!(status, 200);
        assert_eq!(
            headers.get("cache-control").map(String::as_str),
            Some("no-store")
        );
        assert_eq!(body["running"], serde_json::json!(true));
        assert_eq!(body["port"], serde_json::json!(19876));
        assert_eq!(body["token"], serde_json::json!(first_secret));
        assert_eq!(body["fingerprint"], serde_json::json!(fp));
        assert_eq!(
            body["connectionUrl"],
            serde_json::json!("wss://127.0.0.1:19876?token=tok_first_secret_111&fp=AA%3ABB%3ACC%3ADD")
        );

        // 4. Token rotation reflects immediately
        let rotated_secret = "tok_rotated_secret_222";
        *remote_info_slot.lock().unwrap() = Some(RemoteConnectionInfo {
            port: 19876,
            token: rotated_secret.to_string(),
            fingerprint: fp.to_string(),
            bound_host: "0.0.0.0".to_string(),
        });
        let (status, headers, body) = send_http_full(
            port,
            Some(&token),
            "GET",
            "/v1/remote-access-handoff",
            None,
        );
        assert_eq!(status, 200);
        assert_eq!(
            headers.get("cache-control").map(String::as_str),
            Some("no-store")
        );
        assert_eq!(body["token"], serde_json::json!(rotated_secret));
        assert_eq!(
            body["connectionUrl"],
            serde_json::json!("wss://127.0.0.1:19876?token=tok_rotated_secret_222&fp=AA%3ABB%3ACC%3ADD")
        );

        // 5. Stopping server returns 503 immediately
        *remote_info_slot.lock().unwrap() = None;
        let (status, headers, body) = send_http_full(
            port,
            Some(&token),
            "GET",
            "/v1/remote-access-handoff",
            None,
        );
        assert_eq!(status, 503);
        assert_eq!(
            headers.get("cache-control").map(String::as_str),
            Some("no-store")
        );
        assert_eq!(body["error"], serde_json::json!("remote_server_not_running"));

        // 6. POST /v1/get-value still redacts settings_token_field
        let (status, body) = send_http(
            port,
            &token,
            "POST",
            "/v1/get-value",
            Some(r#"{"target":"settings_token_field"}"#),
        );
        assert_eq!(status, 200);
        assert_eq!(
            body,
            serde_json::json!({ "redacted": true, "value": "***" })
        );

        // 7. Zero secrets ever written to logs
        let captured = logs.lock().unwrap();
        for line in captured.iter() {
            assert!(!line.contains(first_secret));
            assert!(!line.contains(rotated_secret));
            assert!(!line.contains(fp));
            assert!(!line.contains("wss://"));
        }

        handle.shutdown();
    }
}
