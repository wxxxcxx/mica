//! HTTP integration tests for `mica serve` bind safety and single-user auth.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod common;

use std::io::{Read, Write};
use std::net::TcpStream;
use std::time::Duration;

use common::{TestServer, dir_str, mica, stderr, write_file};
use serde_json::{Value, json};
use tempfile::TempDir;

struct HttpResult {
    status: u16,
    headers: String,
    body: String,
}

impl HttpResult {
    fn json(&self) -> Value {
        serde_json::from_str(&self.body).unwrap_or(Value::Null)
    }
}

fn send(
    port: u16,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: Option<&str>,
) -> HttpResult {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let payload = body.unwrap_or("");
    let mut request =
        format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n");
    if body.is_some() {
        request.push_str("Content-Type: application/json\r\n");
    }
    for (name, value) in headers {
        request.push_str(&format!("{name}: {value}\r\n"));
    }
    request.push_str(&format!("Content-Length: {}\r\n\r\n", payload.len()));
    stream.write_all(request.as_bytes()).unwrap();
    stream.write_all(payload.as_bytes()).unwrap();
    let mut raw = Vec::new();
    stream.read_to_end(&mut raw).unwrap();
    let Some(split) = raw.windows(4).position(|window| window == b"\r\n\r\n") else {
        return HttpResult {
            status: 0,
            headers: String::new(),
            body: String::new(),
        };
    };
    let headers = String::from_utf8_lossy(&raw[..split]).to_ascii_lowercase();
    let raw_body = &raw[split + 4..];
    let bytes = if headers.contains("transfer-encoding: chunked") {
        decode_chunked(raw_body)
    } else {
        raw_body.to_vec()
    };
    let status = headers
        .split_whitespace()
        .nth(1)
        .and_then(|code| code.parse().ok())
        .unwrap_or(0);
    HttpResult {
        status,
        headers,
        body: String::from_utf8_lossy(&bytes).into_owned(),
    }
}

fn decode_chunked(raw: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut rest = raw;
    while let Some(split) = rest.windows(2).position(|window| window == b"\r\n") {
        let size_line = String::from_utf8_lossy(&rest[..split]);
        let Ok(size) = usize::from_str_radix(size_line.trim(), 16) else {
            break;
        };
        if size == 0 {
            break;
        }
        let start = split + 2;
        if rest.len() < start + size {
            out.extend_from_slice(&rest[start..]);
            break;
        }
        out.extend_from_slice(&rest[start..start + size]);
        rest = &rest[start + size..];
        if rest.starts_with(b"\r\n") {
            rest = &rest[2..];
        }
    }
    out
}

fn bearer_header(token: &str) -> String {
    format!("Bearer {token}")
}

fn session_cookie(headers: &str) -> String {
    let line = headers
        .lines()
        .find(|line| line.starts_with("set-cookie:"))
        .expect("set-cookie header");
    let value = line["set-cookie:".len()..].trim();
    value.split(';').next().unwrap().trim().to_owned()
}

#[test]
fn non_loopback_bind_without_token_is_refused() {
    let dir = TempDir::new().unwrap();
    let output = mica(&["serve", "--host", "0.0.0.0", "--root", dir_str(&dir)]);
    assert_eq!(output.status.code(), Some(1));
    let err = stderr(&output);
    assert!(
        err.contains("refusing to bind non-loopback") && err.contains("API token"),
        "stderr: {err}"
    );
}

#[test]
fn token_and_password_auth_flow() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "note.md", "# Note\n\n#alpha\n");
    let server = TestServer::start_with_args(
        dir.path(),
        &[
            "--api-token",
            "secret123",
            "--auth-username",
            "w",
            "--auth-password",
            "pass",
        ],
    );

    let anonymous_notes = send(server.port, "GET", "/api/notes", &[], None);
    assert_eq!(anonymous_notes.status, 401);

    let anonymous_me = send(server.port, "GET", "/api/auth/me", &[], None);
    assert_eq!(anonymous_me.status, 200);
    let me = anonymous_me.json();
    assert_eq!(me["auth_enabled"], json!(true));
    assert_eq!(me["authenticated"], json!(false));
    assert_eq!(me["username"], json!("w"));

    let good_bearer = bearer_header("secret123");
    let token_notes = send(
        server.port,
        "GET",
        "/api/notes",
        &[("Authorization", good_bearer.as_str())],
        None,
    );
    assert_eq!(token_notes.status, 200);

    let bad_bearer = bearer_header("wrong-token");
    let wrong_token_notes = send(
        server.port,
        "GET",
        "/api/notes",
        &[("Authorization", bad_bearer.as_str())],
        None,
    );
    assert_eq!(wrong_token_notes.status, 401);

    let bad_login = send(
        server.port,
        "POST",
        "/api/auth/login",
        &[],
        Some(&json!({"username": "w", "password": "nope"}).to_string()),
    );
    assert_eq!(bad_login.status, 401);

    let bad_user_login = send(
        server.port,
        "POST",
        "/api/auth/login",
        &[],
        Some(&json!({"username": "other", "password": "pass"}).to_string()),
    );
    assert_eq!(bad_user_login.status, 401);

    let login = send(
        server.port,
        "POST",
        "/api/auth/login",
        &[],
        Some(&json!({"username": "w", "password": "pass"}).to_string()),
    );
    assert_eq!(login.status, 200, "{}", login.body);
    assert!(login.headers.contains("set-cookie: mica_session="));
    assert!(login.headers.contains("httponly"));
    let cookie = session_cookie(&login.headers);
    assert!(cookie.starts_with("mica_session="));

    let cookie_notes = send(
        server.port,
        "GET",
        "/api/notes",
        &[("Cookie", cookie.as_str())],
        None,
    );
    assert_eq!(cookie_notes.status, 200);

    let cookie_me = send(
        server.port,
        "GET",
        "/api/auth/me",
        &[("Cookie", cookie.as_str())],
        None,
    );
    assert_eq!(cookie_me.status, 200);
    assert_eq!(cookie_me.json()["authenticated"], json!(true));

    let logout = send(
        server.port,
        "POST",
        "/api/auth/logout",
        &[("Cookie", cookie.as_str())],
        None,
    );
    assert_eq!(logout.status, 200);
    assert!(logout.headers.contains("max-age=0"));

    let stale_notes = send(
        server.port,
        "GET",
        "/api/notes",
        &[("Cookie", cookie.as_str())],
        None,
    );
    assert_eq!(stale_notes.status, 401);
}

#[test]
fn auth_file_credentials_work_and_are_not_leaked() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "note.md", "# Note\n");
    write_file(
        dir.path(),
        ".mica/auth.toml",
        "[auth]\ntoken = \"filetok\"\nusername = \"fileuser\"\npassword = \"filepass\"\nnickname = \"File\"\n",
    );
    let server = TestServer::start(dir.path());

    let anonymous_notes = send(server.port, "GET", "/api/notes", &[], None);
    assert_eq!(anonymous_notes.status, 401);

    let bearer = bearer_header("filetok");
    let token_notes = send(
        server.port,
        "GET",
        "/api/notes",
        &[("Authorization", bearer.as_str())],
        None,
    );
    assert_eq!(token_notes.status, 200);

    let login = send(
        server.port,
        "POST",
        "/api/auth/login",
        &[],
        Some(&json!({"username": "fileuser", "password": "filepass"}).to_string()),
    );
    assert_eq!(login.status, 200, "{}", login.body);
    assert_eq!(login.json()["nickname"], json!("File"));

    let config = send(
        server.port,
        "GET",
        "/api/config",
        &[("Authorization", bearer.as_str())],
        None,
    );
    assert_eq!(config.status, 200);
    assert!(!config.body.contains("filetok"), "{}", config.body);
    assert!(!config.body.contains("filepass"), "{}", config.body);
}
