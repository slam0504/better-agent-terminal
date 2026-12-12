use crate::dev_test_channel::auth::verify_authorization_header;
use crate::dev_test_channel::gate::GateRejection;
use std::collections::HashMap;
use std::io::{self, Read, Write};
use std::net::{IpAddr, Ipv4Addr, Shutdown, SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::Duration;

pub const MAX_HEADER_BYTES: usize = 16 * 1024;
pub const MAX_BODY_BYTES: usize = 256 * 1024;
pub const DEFAULT_READ_TIMEOUT: Duration = Duration::from_secs(5);
pub const DEFAULT_WRITE_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_CONCURRENT_CONNECTIONS: usize = 32;

#[derive(Debug, Clone)]
pub struct HttpRequest {
    pub method: String,
    pub path: String,
    pub query: Option<String>,
    pub headers: HashMap<String, String>,
    #[allow(dead_code)]
    pub body: Vec<u8>,
}

fn percent_decode(input: &str) -> Result<String, String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' => {
                if i + 2 >= bytes.len() {
                    return Err("incomplete percent-encoding in query string".to_string());
                }
                let hex = std::str::from_utf8(&bytes[i + 1..i + 3])
                    .map_err(|_| "invalid percent-encoding in query string".to_string())?;
                let byte = u8::from_str_radix(hex, 16)
                    .map_err(|_| "invalid percent-encoding in query string".to_string())?;
                out.push(byte);
                i += 3;
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8(out).map_err(|_| "invalid utf-8 in query string".to_string())
}

pub fn parse_query_params(query: &str) -> Result<Vec<(String, String)>, String> {
    let mut params = Vec::new();
    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (raw_key, raw_val) = match pair.split_once('=') {
            Some((k, v)) => (k, v),
            None => (pair, ""),
        };
        let key = percent_decode(raw_key)?;
        let val = percent_decode(raw_val)?;
        params.push((key, val));
    }
    Ok(params)
}

impl HttpRequest {
    pub fn query_params(&self) -> Result<Vec<(String, String)>, String> {
        match &self.query {
            Some(q) => parse_query_params(q),
            None => Ok(Vec::new()),
        }
    }
}

#[derive(Debug, Clone)]
pub struct HttpResponse {
    pub status: u16,
    pub reason: &'static str,
    pub headers: Vec<(String, String)>,
    pub body: String,
}

impl HttpResponse {
    pub fn json(status: u16, reason: &'static str, value: &serde_json::Value) -> Self {
        Self {
            status,
            reason,
            headers: Vec::new(),
            body: value.to_string(),
        }
    }

    pub fn with_header(mut self, name: impl Into<String>, value: impl Into<String>) -> Self {
        self.headers.push((name.into(), value.into()));
        self
    }

    pub fn unauthorized() -> Self {
        Self::json(
            401,
            "Unauthorized",
            &serde_json::json!({ "error": "unauthorized" }),
        )
    }

    pub fn not_found() -> Self {
        Self::json(404, "Not Found", &serde_json::json!({ "error": "not_found" }))
    }

    pub fn bad_request(message: &str) -> Self {
        Self::json(
            400,
            "Bad Request",
            &serde_json::json!({ "error": "bad_request", "message": message }),
        )
    }

    pub fn payload_too_large() -> Self {
        Self::json(
            413,
            "Payload Too Large",
            &serde_json::json!({ "error": "payload_too_large" }),
        )
    }
}

pub type RouteHandler = Arc<dyn Fn(&HttpRequest) -> Option<HttpResponse> + Send + Sync>;

pub struct ServerConfig {
    pub token: String,
    pub bridge_ready: Arc<AtomicBool>,
    pub route_handler: Option<RouteHandler>,
    pub read_timeout: Duration,
    pub write_timeout: Duration,
    pub max_body_bytes: usize,
}

impl ServerConfig {
    pub fn new(token: String, bridge_ready: Arc<AtomicBool>) -> Self {
        Self {
            token,
            bridge_ready,
            route_handler: None,
            read_timeout: DEFAULT_READ_TIMEOUT,
            write_timeout: DEFAULT_WRITE_TIMEOUT,
            max_body_bytes: MAX_BODY_BYTES,
        }
    }
}

pub struct ServerHandle {
    addr: SocketAddr,
    shutdown: Arc<AtomicBool>,
    join_handle: Option<JoinHandle<()>>,
}

impl ServerHandle {
    #[allow(dead_code)]
    pub fn addr(&self) -> SocketAddr {
        self.addr
    }

    pub fn port(&self) -> u16 {
        self.addr.port()
    }

    pub fn shutdown(mut self) {
        self.shutdown.store(true, Ordering::Release);
        let _ = TcpStream::connect_timeout(&self.addr, Duration::from_millis(200));
        if let Some(handle) = self.join_handle.take() {
            let _ = handle.join();
        }
    }
}

pub fn format_started_log_message(port: u16) -> String {
    format!("dev-test-channel started on 127.0.0.1:{port}")
}

pub fn format_skipped_log_message(reason: &GateRejection) -> String {
    format!("dev-test-channel not started: {reason}")
}

pub fn start_server(config: ServerConfig) -> io::Result<ServerHandle> {
    let listener = TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, 0)))?;
    let addr = listener.local_addr()?;
    if addr.ip() != IpAddr::V4(Ipv4Addr::LOCALHOST) {
        return Err(io::Error::new(
            io::ErrorKind::AddrNotAvailable,
            "dev-test-channel must bind exclusively to 127.0.0.1",
        ));
    }

    let shutdown = Arc::new(AtomicBool::new(false));
    let shutdown_for_loop = Arc::clone(&shutdown);
    let active_connections = Arc::new(AtomicUsize::new(0));
    let shared = Arc::new(config);

    let join_handle = thread::Builder::new()
        .name("dev-test-channel".into())
        .spawn(move || {
            for incoming in listener.incoming() {
                if shutdown_for_loop.load(Ordering::Acquire) {
                    break;
                }
                let Ok(stream) = incoming else {
                    if shutdown_for_loop.load(Ordering::Acquire) {
                        break;
                    }
                    continue;
                };
                if shutdown_for_loop.load(Ordering::Acquire) {
                    let _ = stream.shutdown(Shutdown::Both);
                    break;
                }

                let prev = active_connections.fetch_add(1, Ordering::AcqRel);
                if prev >= MAX_CONCURRENT_CONNECTIONS {
                    active_connections.fetch_sub(1, Ordering::AcqRel);
                    let _ = stream.shutdown(Shutdown::Both);
                    continue;
                }

                let cfg = Arc::clone(&shared);
                let counter = Arc::clone(&active_connections);
                let _ = thread::Builder::new()
                    .name("dev-test-channel-conn".into())
                    .spawn(move || {
                        handle_connection(stream, &cfg);
                        counter.fetch_sub(1, Ordering::AcqRel);
                    });
            }
        })?;

    Ok(ServerHandle {
        addr,
        shutdown,
        join_handle: Some(join_handle),
    })
}

enum ReadRequestOutcome {
    Request(HttpRequest),
    Respond(HttpResponse),
    Close,
}

fn handle_connection(mut stream: TcpStream, config: &ServerConfig) {
    let _ = stream.set_read_timeout(Some(config.read_timeout));
    let _ = stream.set_write_timeout(Some(config.write_timeout));

    let response = match read_http_request(&mut stream, config.max_body_bytes) {
        ReadRequestOutcome::Close => {
            let _ = stream.shutdown(Shutdown::Both);
            return;
        }
        ReadRequestOutcome::Respond(resp) => resp,
        ReadRequestOutcome::Request(req) => dispatch_request(&req, config),
    };

    let _ = write_http_response(&mut stream, &response);
    let _ = stream.shutdown(Shutdown::Both);
}

fn dispatch_request(req: &HttpRequest, config: &ServerConfig) -> HttpResponse {
    let auth_header = req.headers.get("authorization").map(String::as_str);
    if !verify_authorization_header(auth_header, &config.token) {
        return HttpResponse::unauthorized();
    }

    if req.method == "GET" && req.path == "/v1/health" {
        return HttpResponse::json(
            200,
            "OK",
            &serde_json::json!({
                "ok": true,
                "version": "1",
                "featureGate": true,
                "bridgeReady": config.bridge_ready.load(Ordering::SeqCst),
            }),
        );
    }

    if let Some(handler) = &config.route_handler {
        if let Some(response) = handler(req) {
            return response;
        }
    }

    HttpResponse::not_found()
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|window| window == b"\r\n\r\n")
}

fn read_http_request(stream: &mut TcpStream, max_body_bytes: usize) -> ReadRequestOutcome {
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 4096];

    let header_end = loop {
        if let Some(pos) = find_header_end(&buf) {
            break pos;
        }
        if buf.len() >= MAX_HEADER_BYTES {
            return ReadRequestOutcome::Respond(HttpResponse::bad_request("headers too large"));
        }
        match stream.read(&mut chunk) {
            Ok(0) => return ReadRequestOutcome::Close,
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if buf.len() > MAX_HEADER_BYTES && find_header_end(&buf).is_none() {
                    return ReadRequestOutcome::Respond(HttpResponse::bad_request(
                        "headers too large",
                    ));
                }
            }
            Err(_) => return ReadRequestOutcome::Close,
        }
    };

    let header_bytes = &buf[..header_end];
    let Ok(header_text) = std::str::from_utf8(header_bytes) else {
        return ReadRequestOutcome::Respond(HttpResponse::bad_request("invalid utf-8 headers"));
    };

    let mut lines = header_text.split("\r\n");
    let Some(request_line) = lines.next() else {
        return ReadRequestOutcome::Respond(HttpResponse::bad_request("missing request line"));
    };

    let mut parts = request_line.split_whitespace();
    let (Some(method), Some(target), Some(version), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return ReadRequestOutcome::Respond(HttpResponse::bad_request("malformed request line"));
    };

    if version != "HTTP/1.1" && version != "HTTP/1.0" {
        return ReadRequestOutcome::Respond(HttpResponse::bad_request("unsupported http version"));
    }
    if !target.starts_with('/') {
        return ReadRequestOutcome::Respond(HttpResponse::bad_request("invalid request target"));
    }

    let (path, query) = match target.split_once('?') {
        Some((p, q)) => (p.to_string(), Some(q.to_string())),
        None => (target.to_string(), None),
    };

    let mut headers = HashMap::new();
    for line in lines {
        if line.is_empty() {
            continue;
        }
        let Some((name, value)) = line.split_once(':') else {
            return ReadRequestOutcome::Respond(HttpResponse::bad_request("malformed header"));
        };
        let key = name.trim().to_ascii_lowercase();
        let val = value.trim().to_string();
        if key.is_empty() {
            return ReadRequestOutcome::Respond(HttpResponse::bad_request("empty header name"));
        }
        if key == "content-length" {
            if let Some(existing) = headers.get(&key) {
                if existing != &val {
                    return ReadRequestOutcome::Respond(HttpResponse::bad_request(
                        "conflicting content-length",
                    ));
                }
            }
        }
        headers.insert(key, val);
    }

    if headers.contains_key("transfer-encoding") {
        return ReadRequestOutcome::Respond(HttpResponse::bad_request(
            "transfer-encoding not supported",
        ));
    }

    let content_length = match headers.get("content-length") {
        None => 0usize,
        Some(raw) => match raw.parse::<usize>() {
            Ok(len) => len,
            Err(_) => {
                return ReadRequestOutcome::Respond(HttpResponse::bad_request(
                    "invalid content-length",
                ))
            }
        },
    };

    if content_length > max_body_bytes {
        return ReadRequestOutcome::Respond(HttpResponse::payload_too_large());
    }

    let body_start = header_end + 4;
    let available = &buf[body_start..];
    let mut body = Vec::with_capacity(content_length);
    if available.len() >= content_length {
        body.extend_from_slice(&available[..content_length]);
    } else {
        body.extend_from_slice(available);
        let remaining = content_length - body.len();
        let old_len = body.len();
        body.resize(old_len + remaining, 0);
        if stream.read_exact(&mut body[old_len..]).is_err() {
            return ReadRequestOutcome::Close;
        }
    }

    ReadRequestOutcome::Request(HttpRequest {
        method: method.to_string(),
        path,
        query,
        headers,
        body,
    })
}

fn write_http_response(stream: &mut TcpStream, response: &HttpResponse) -> io::Result<()> {
    let mut extra_headers = String::new();
    for (name, value) in &response.headers {
        extra_headers.push_str(name);
        extra_headers.push_str(": ");
        extra_headers.push_str(value);
        extra_headers.push_str("\r\n");
    }
    let wire = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n{}\r\n{}",
        response.status,
        response.reason,
        response.body.len(),
        extra_headers,
        response.body
    );
    stream.write_all(wire.as_bytes())?;
    stream.flush()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dev_test_channel::auth::generate_token;

    fn read_until_server_closes(stream: &mut TcpStream) -> Vec<u8> {
        let mut buf = Vec::new();
        match stream.read_to_end(&mut buf) {
            Ok(_) => buf,
            Err(err)
                if matches!(
                    err.kind(),
                    io::ErrorKind::ConnectionReset | io::ErrorKind::BrokenPipe
                ) =>
            {
                buf
            }
            Err(err) => panic!(
                "expected server to close connection cleanly (EOF / ConnectionReset / BrokenPipe), got {err} (kind={:?})",
                err.kind()
            ),
        }
    }

    fn send_raw_http(port: u16, raw: &[u8]) -> (u16, String) {
        let mut stream =
            TcpStream::connect(("127.0.0.1", port)).expect("connect to test channel server");
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .expect("set read timeout");
        stream.write_all(raw).expect("write request");
        stream.flush().expect("flush request");

        let buf = read_until_server_closes(&mut stream);
        let text = String::from_utf8_lossy(&buf).to_string();
        let status = text
            .lines()
            .next()
            .and_then(|line| line.split_whitespace().nth(1))
            .and_then(|code| code.parse::<u16>().ok())
            .unwrap_or(0);
        let body = text
            .split_once("\r\n\r\n")
            .map(|(_, b)| b.to_string())
            .unwrap_or_default();
        (status, body)
    }

    #[test]
    fn binds_exclusively_to_loopback_127_0_0_1() {
        let token = generate_token();
        let ready = Arc::new(AtomicBool::new(false));
        let handle = start_server(ServerConfig::new(token, ready)).expect("start server");
        assert_eq!(handle.addr().ip(), IpAddr::V4(Ipv4Addr::LOCALHOST));
        assert_ne!(handle.port(), 0);
        handle.shutdown();
    }

    #[test]
    fn rejects_missing_wrong_and_malformed_authorization_with_401() {
        let token = generate_token();
        let ready = Arc::new(AtomicBool::new(false));
        let handle = start_server(ServerConfig::new(token.clone(), ready)).expect("start server");
        let port = handle.port();

        // Missing Authorization header
        let (status, body) = send_raw_http(
            port,
            b"GET /v1/health HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
        );
        assert_eq!(status, 401);
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&body).unwrap(),
            serde_json::json!({ "error": "unauthorized" })
        );

        // Wrong token
        let wrong = generate_token();
        let req = format!(
            "GET /v1/health HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {wrong}\r\n\r\n"
        );
        let (status, body) = send_raw_http(port, req.as_bytes());
        assert_eq!(status, 401);
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&body).unwrap(),
            serde_json::json!({ "error": "unauthorized" })
        );

        // Wrong format (missing Bearer prefix)
        let req = format!(
            "GET /v1/health HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: {token}\r\n\r\n"
        );
        let (status, body) = send_raw_http(port, req.as_bytes());
        assert_eq!(status, 401);
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&body).unwrap(),
            serde_json::json!({ "error": "unauthorized" })
        );

        handle.shutdown();
    }

    #[test]
    fn health_endpoint_succeeds_with_valid_bearer_token() {
        let token = generate_token();
        let ready = Arc::new(AtomicBool::new(false));
        let handle =
            start_server(ServerConfig::new(token.clone(), ready.clone())).expect("start server");
        let port = handle.port();

        let req = format!(
            "GET /v1/health HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\n\r\n"
        );
        let (status, body) = send_raw_http(port, req.as_bytes());
        assert_eq!(status, 200);
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&body).unwrap(),
            serde_json::json!({
                "ok": true,
                "version": "1",
                "featureGate": true,
                "bridgeReady": false
            })
        );

        ready.store(true, Ordering::SeqCst);
        let (status, body) = send_raw_http(port, req.as_bytes());
        assert_eq!(status, 200);
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&body).unwrap()["bridgeReady"],
            serde_json::json!(true)
        );

        handle.shutdown();
    }

    #[test]
    fn unknown_path_returns_404_and_malformed_request_returns_400() {
        let token = generate_token();
        let ready = Arc::new(AtomicBool::new(false));
        let handle = start_server(ServerConfig::new(token.clone(), ready)).expect("start server");
        let port = handle.port();

        let req = format!(
            "GET /v1/does-not-exist HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\n\r\n"
        );
        let (status, body) = send_raw_http(port, req.as_bytes());
        assert_eq!(status, 404);
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&body).unwrap(),
            serde_json::json!({ "error": "not_found" })
        );

        // Malformed request line
        let (status, _body) = send_raw_http(port, b"NOT_A_VALID_HTTP_LINE\r\n\r\n");
        assert_eq!(status, 400);

        handle.shutdown();
    }

    #[test]
    fn oversized_body_returns_413_and_closes_connection() {
        let token = generate_token();
        let ready = Arc::new(AtomicBool::new(false));
        let mut config = ServerConfig::new(token.clone(), ready);
        config.max_body_bytes = 1024;
        let handle = start_server(config).expect("start server");
        let port = handle.port();

        let req = format!(
            "POST /v1/query HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\nContent-Length: 2048\r\n\r\n"
        );
        let start = std::time::Instant::now();
        let mut stream =
            TcpStream::connect(("127.0.0.1", port)).expect("connect to test channel server");
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .expect("set read timeout");
        stream.write_all(req.as_bytes()).expect("write request");
        stream.flush().expect("flush request");

        // Must receive EOF / ConnectionReset / BrokenPipe from server (never TimedOut / WouldBlock)
        let buf = read_until_server_closes(&mut stream);
        assert!(
            start.elapsed() < Duration::from_secs(2),
            "server must close connection promptly after 413 response, elapsed={:?}",
            start.elapsed()
        );

        let text = String::from_utf8_lossy(&buf);
        let status = text
            .lines()
            .next()
            .and_then(|line| line.split_whitespace().nth(1))
            .and_then(|code| code.parse::<u16>().ok())
            .unwrap_or(0);
        let body = text
            .split_once("\r\n\r\n")
            .map(|(_, b)| b)
            .unwrap_or_default();
        assert_eq!(status, 413);
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(body).unwrap()["error"],
            serde_json::json!("payload_too_large")
        );

        handle.shutdown();
    }

    #[test]
    fn slow_connection_times_out_and_closes_without_blocking_other_clients() {
        let token = generate_token();
        let ready = Arc::new(AtomicBool::new(false));
        let mut config = ServerConfig::new(token.clone(), ready);
        config.read_timeout = Duration::from_millis(150);
        let handle = start_server(config).expect("start server");
        let port = handle.port();

        // Open a slow connection that sends partial headers and stalls
        let mut slow = TcpStream::connect(("127.0.0.1", port)).expect("connect slow");
        slow.set_read_timeout(Some(Duration::from_secs(3)))
            .expect("set timeout");
        slow.write_all(b"GET /v1/health HTTP/1.1\r\n").unwrap();
        slow.flush().unwrap();

        // Meanwhile another client can still get a 200 response
        let req = format!(
            "GET /v1/health HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\n\r\n"
        );
        let (status, _) = send_raw_http(port, req.as_bytes());
        assert_eq!(status, 200);

        // Server must actively close the slow connection after read_timeout (never client TimedOut)
        let wait_start = std::time::Instant::now();
        let closed_buf = read_until_server_closes(&mut slow);
        assert!(
            closed_buf.is_empty(),
            "timed-out slow connection should close without response body"
        );
        assert!(
            wait_start.elapsed() < Duration::from_secs(2),
            "slow connection should close shortly after server 150ms read_timeout, elapsed={:?}",
            wait_start.elapsed()
        );

        handle.shutdown();
    }

    #[test]
    fn started_log_message_contains_loopback_port_and_never_contains_token() {
        let token = generate_token();
        let msg = format_started_log_message(54321);
        assert_eq!(msg, "dev-test-channel started on 127.0.0.1:54321");
        assert!(!msg.contains(&token));
    }

    #[test]
    fn custom_route_handler_receives_authenticated_requests_only() {
        let token = generate_token();
        let ready = Arc::new(AtomicBool::new(false));
        let mut config = ServerConfig::new(token.clone(), ready);
        config.route_handler = Some(Arc::new(|req: &HttpRequest| {
            if req.method == "POST" && req.path == "/v1/echo" {
                let text = String::from_utf8_lossy(&req.body).to_string();
                Some(HttpResponse::json(
                    200,
                    "OK",
                    &serde_json::json!({ "echo": text }),
                ))
            } else {
                None
            }
        }));
        let handle = start_server(config).expect("start server");
        let port = handle.port();

        // Unauthenticated request to custom route is still rejected with 401
        let unauth = "POST /v1/echo HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 5\r\n\r\nhello";
        let (status, _) = send_raw_http(port, unauth.as_bytes());
        assert_eq!(status, 401);

        // Authenticated request reaches custom route handler with body intact
        let auth = format!(
            "POST /v1/echo HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\nContent-Length: 5\r\n\r\nhello"
        );
        let (status, body) = send_raw_http(port, auth.as_bytes());
        assert_eq!(status, 200);
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&body).unwrap(),
            serde_json::json!({ "echo": "hello" })
        );

        handle.shutdown();
    }

    #[test]
    fn preserves_and_decodes_query_strings_on_http_requests() {
        let token = generate_token();
        let ready = Arc::new(AtomicBool::new(false));
        let mut config = ServerConfig::new(token.clone(), ready);
        config.route_handler = Some(Arc::new(|req: &HttpRequest| {
            if req.method == "GET" && req.path == "/v1/status" {
                match req.query_params() {
                    Ok(params) => {
                        let window = params
                            .iter()
                            .find(|(k, _)| k == "window")
                            .map(|(_, v)| v.as_str());
                        if let Some(w) = window {
                            if w.trim().is_empty() {
                                return Some(HttpResponse::bad_request("empty window query parameter"));
                            }
                        }
                        Some(HttpResponse::json(
                            200,
                            "OK",
                            &serde_json::json!({
                                "path": req.path,
                                "rawQuery": req.query,
                                "params": params,
                            }),
                        ))
                    }
                    Err(err) => Some(HttpResponse::bad_request(&err)),
                }
            } else {
                None
            }
        }));
        let handle = start_server(config).expect("start server");
        let port = handle.port();

        let req = format!(
            "GET /v1/status?window=win-2 HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\n\r\n"
        );
        let (status, body) = send_raw_http(port, req.as_bytes());
        assert_eq!(status, 200);
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&body).unwrap(),
            serde_json::json!({
                "path": "/v1/status",
                "rawQuery": "window=win-2",
                "params": [["window", "win-2"]],
            })
        );

        let decoded_req = format!(
            "GET /v1/status?window=win%202&tag=a%2Bb HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\n\r\n"
        );
        let (status, body) = send_raw_http(port, decoded_req.as_bytes());
        assert_eq!(status, 200);
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&body).unwrap()["params"],
            serde_json::json!([["window", "win 2"], ["tag", "a+b"]])
        );

        let empty_val_req = format!(
            "GET /v1/status?window= HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\n\r\n"
        );
        let (status, body) = send_raw_http(port, empty_val_req.as_bytes());
        assert_eq!(status, 400);
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&body).unwrap()["error"],
            serde_json::json!("bad_request")
        );

        let invalid_pct_req = format!(
            "GET /v1/status?window=%ZZ HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\n\r\n"
        );
        let (status, body) = send_raw_http(port, invalid_pct_req.as_bytes());
        assert_eq!(status, 400);
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&body).unwrap()["error"],
            serde_json::json!("bad_request")
        );

        handle.shutdown();
    }
}
