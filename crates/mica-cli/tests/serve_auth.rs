//! HTTP integration tests for `mica serve` bind safety and single-user auth.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod common;

use std::io::{Read, Write};
use std::net::TcpStream;
use std::time::Duration;

use common::{TestServer, dir_str, mica, mica_with_env, stderr, write_file};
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
    let has_host = headers
        .iter()
        .any(|(name, _)| name.eq_ignore_ascii_case("host"));
    let mut request = format!("{method} {path} HTTP/1.1\r\n");
    if !has_host {
        request.push_str(&format!("Host: 127.0.0.1:{port}\r\n"));
    }
    request.push_str("Connection: close\r\n");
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
    assert_eq!(output.status.code(), Some(5));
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
    let server = TestServer::start_with_env(
        dir.path(),
        &[
            ("MICA_API_TOKEN", "secret123"),
            ("MICA_USERNAME", "w"),
            ("MICA_PASSWORD", "pass"),
        ],
    );

    let anonymous_notes = send(server.port, "GET", "/api/notes", &[], None);
    assert_eq!(anonymous_notes.status, 401);

    let anonymous_me = send(server.port, "GET", "/api/auth/me", &[], None);
    assert_eq!(anonymous_me.status, 200);
    let me = anonymous_me.json();
    assert_eq!(me["auth_enabled"], json!(true));
    assert_eq!(me["authenticated"], json!(false));
    assert!(me.get("username").is_none(), "me: {me}");
    assert!(me.get("nickname").is_none(), "me: {me}");

    let good_bearer = bearer_header("secret123");
    let token_notes = send(
        server.port,
        "GET",
        "/api/notes",
        &[("Authorization", good_bearer.as_str())],
        None,
    );
    assert_eq!(token_notes.status, 200);

    let lowercase_scheme = "bEaReR secret123";
    let scheme_notes = send(
        server.port,
        "GET",
        "/api/notes",
        &[("Authorization", lowercase_scheme)],
        None,
    );
    assert_eq!(scheme_notes.status, 200);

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
    assert!(login.headers.contains("samesite=lax"));
    assert!(login.headers.contains("max-age=604800"));
    let cookie = session_cookie(&login.headers);
    assert!(cookie.starts_with("mica_session="));

    let second_login = send(
        server.port,
        "POST",
        "/api/auth/login",
        &[],
        Some(&json!({"username": "w", "password": "pass"}).to_string()),
    );
    assert_eq!(second_login.status, 200);
    let second_cookie = session_cookie(&second_login.headers);
    assert_ne!(cookie, second_cookie);
    assert!(second_cookie.len() > "mica_session=".len() + 32);

    let secure_login = send(
        server.port,
        "POST",
        "/api/auth/login",
        &[("X-Forwarded-Proto", "https")],
        Some(&json!({"username": "w", "password": "pass"}).to_string()),
    );
    assert_eq!(secure_login.status, 200);
    assert!(secure_login.headers.contains("; secure"));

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
fn legacy_auth_file_is_ignored_and_env_credentials_work() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "note.md", "# Note\n");
    write_file(
        dir.path(),
        ".mica/auth.toml",
        "[auth]\ntoken = \"filetok\"\nusername = \"fileuser\"\npassword = \"filepass\"\nnickname = \"File\"\n",
    );
    {
        let server = TestServer::start(dir.path());
        let me = send(server.port, "GET", "/api/auth/me", &[], None);
        assert_eq!(me.status, 200);
        assert_eq!(me.json()["auth_enabled"], json!(false));
        let notes = send(server.port, "GET", "/api/notes", &[], None);
        assert_eq!(notes.status, 200);
        let login = send(
            server.port,
            "POST",
            "/api/auth/login",
            &[],
            Some(&json!({"username": "fileuser", "password": "filepass"}).to_string()),
        );
        assert_eq!(login.status, 400);
    }

    let server = TestServer::start_with_env(
        dir.path(),
        &[
            ("MICA_API_TOKEN", "envtok"),
            ("MICA_AUTH_USERNAME", "envuser"),
            ("MICA_AUTH_PASSWORD", "envpass"),
            ("MICA_AUTH_NICKNAME", "Env"),
        ],
    );
    let anonymous_notes = send(server.port, "GET", "/api/notes", &[], None);
    assert_eq!(anonymous_notes.status, 401);

    let file_bearer = bearer_header("filetok");
    let rejected = send(
        server.port,
        "GET",
        "/api/notes",
        &[("Authorization", file_bearer.as_str())],
        None,
    );
    assert_eq!(rejected.status, 401);

    let env_bearer = bearer_header("envtok");
    let accepted = send(
        server.port,
        "GET",
        "/api/notes",
        &[("Authorization", env_bearer.as_str())],
        None,
    );
    assert_eq!(accepted.status, 200);

    let login = send(
        server.port,
        "POST",
        "/api/auth/login",
        &[],
        Some(&json!({"username": "envuser", "password": "envpass"}).to_string()),
    );
    assert_eq!(login.status, 200, "{}", login.body);
    assert_eq!(login.json()["nickname"], json!("Env"));

    let config = send(
        server.port,
        "GET",
        "/api/config",
        &[("Authorization", env_bearer.as_str())],
        None,
    );
    assert_eq!(config.status, 200);
    assert!(!config.body.contains("envtok"), "{}", config.body);
    assert!(!config.body.contains("envpass"), "{}", config.body);
}

#[test]
fn host_and_origin_validation_blocks_rebinding_and_cross_site_writes() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "note.md", "# Note\n");
    let server = TestServer::start_with_env(dir.path(), &[("MICA_TRUST_PROXY", "1")]);

    let evil_host = send(
        server.port,
        "GET",
        "/api/notes",
        &[("Host", "evil.example")],
        None,
    );
    assert_eq!(evil_host.status, 403, "{}", evil_host.body);

    let evil_origin = send(
        server.port,
        "POST",
        "/api/reindex",
        &[("Origin", "http://evil.example")],
        None,
    );
    assert_eq!(evil_origin.status, 403, "{}", evil_origin.body);

    let normal = send(server.port, "GET", "/api/notes", &[], None);
    assert_eq!(normal.status, 200);

    let same_origin = send(
        server.port,
        "POST",
        "/api/reindex",
        &[("Origin", &format!("http://127.0.0.1:{}", server.port))],
        None,
    );
    assert_eq!(same_origin.status, 200, "{}", same_origin.body);

    let missing_origin = send(server.port, "POST", "/api/reindex", &[], None);
    assert_eq!(missing_origin.status, 200, "{}", missing_origin.body);

    let other_port = send(
        server.port,
        "POST",
        "/api/reindex",
        &[(
            "Origin",
            &format!("http://127.0.0.1:{}", server.port.saturating_add(1)),
        )],
        None,
    );
    assert_eq!(other_port.status, 403, "{}", other_port.body);

    let other_host = send(
        server.port,
        "POST",
        "/api/reindex",
        &[("Origin", &format!("http://localhost:{}", server.port))],
        None,
    );
    assert_eq!(other_host.status, 403, "{}", other_host.body);

    let wrong_scheme = send(
        server.port,
        "POST",
        "/api/reindex",
        &[("Origin", &format!("https://127.0.0.1:{}", server.port))],
        None,
    );
    assert_eq!(wrong_scheme.status, 403, "{}", wrong_scheme.body);

    let forwarded_https = send(
        server.port,
        "POST",
        "/api/reindex",
        &[
            ("X-Forwarded-Proto", "https"),
            ("Origin", &format!("https://127.0.0.1:{}", server.port)),
        ],
        None,
    );
    assert_eq!(forwarded_https.status, 200, "{}", forwarded_https.body);
    drop(server);

    let allowed = TestServer::start_with_env(
        dir.path(),
        &[
            ("MICA_ALLOWED_HOSTS", "notes.example,other.example:8443"),
            ("MICA_TRUST_PROXY", "1"),
        ],
    );
    let custom_host = send(
        allowed.port,
        "GET",
        "/api/notes",
        &[("Host", "notes.example")],
        None,
    );
    assert_eq!(custom_host.status, 200, "{}", custom_host.body);
    let still_blocked = send(
        allowed.port,
        "GET",
        "/api/notes",
        &[("Host", "evil.example")],
        None,
    );
    assert_eq!(still_blocked.status, 403);
}

#[test]
fn login_rate_limit_locks_after_five_failures() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "note.md", "# Note\n");
    let server = TestServer::start_with_env(
        dir.path(),
        &[("MICA_USERNAME", "w"), ("MICA_PASSWORD", "pass")],
    );
    for attempt in 0..5 {
        let failed = send(
            server.port,
            "POST",
            "/api/auth/login",
            &[],
            Some(&json!({"username": "w", "password": "wrong"}).to_string()),
        );
        assert_eq!(failed.status, 401, "attempt {attempt}");
    }
    let locked = send(
        server.port,
        "POST",
        "/api/auth/login",
        &[],
        Some(&json!({"username": "w", "password": "pass"}).to_string()),
    );
    assert_eq!(locked.status, 429, "{}", locked.body);
}

#[test]
fn blank_credentials_and_password_without_username_disable_auth() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "note.md", "# Note\n");
    let blank = TestServer::start_with_env(
        dir.path(),
        &[
            ("MICA_API_TOKEN", "   "),
            ("MICA_AUTH_PASSWORD", "\t "),
            ("MICA_AUTH_USERNAME", "  "),
        ],
    );
    let me = send(blank.port, "GET", "/api/auth/me", &[], None);
    assert_eq!(me.status, 200);
    assert_eq!(me.json()["auth_enabled"], json!(false));
    let notes = send(blank.port, "GET", "/api/notes", &[], None);
    assert_eq!(notes.status, 200);
    drop(blank);

    let password_only = TestServer::start_with_env(dir.path(), &[("MICA_PASSWORD", "pass")]);
    let me = send(password_only.port, "GET", "/api/auth/me", &[], None);
    assert_eq!(me.json()["auth_enabled"], json!(false));
    let login = send(
        password_only.port,
        "POST",
        "/api/auth/login",
        &[],
        Some(&json!({"username": "anyone", "password": "pass"}).to_string()),
    );
    assert_eq!(login.status, 400);
}

#[test]
fn unauthenticated_forwarded_requests_are_refused_unless_trust_proxy() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "note.md", "# Note\n");

    let server = TestServer::start(dir.path());
    let plain = send(server.port, "GET", "/api/notes", &[], None);
    assert_eq!(plain.status, 200, "{}", plain.body);
    for (name, value) in [
        ("X-Forwarded-For", "203.0.113.9"),
        ("X-Forwarded-Proto", "https"),
        ("Forwarded", "for=203.0.113.9;proto=https"),
    ] {
        let notes = send(server.port, "GET", "/api/notes", &[(name, value)], None);
        assert_eq!(notes.status, 403, "{name}: {}", notes.body);
        assert!(
            notes.body.contains("MICA_API_TOKEN") && notes.body.contains("MICA_TRUST_PROXY"),
            "{name}: {}",
            notes.body
        );
        let root = send(server.port, "GET", "/", &[(name, value)], None);
        assert_eq!(root.status, 403, "{name}: {}", root.body);
    }
    let uppercase_header = send(
        server.port,
        "GET",
        "/api/notes",
        &[("x-forwarded-for", "203.0.113.9")],
        None,
    );
    assert_eq!(uppercase_header.status, 403, "{}", uppercase_header.body);
    drop(server);

    let trusted = TestServer::start_with_env(dir.path(), &[("MICA_TRUST_PROXY", "true")]);
    let forwarded = send(
        trusted.port,
        "GET",
        "/api/notes",
        &[("X-Forwarded-For", "203.0.113.9")],
        None,
    );
    assert_eq!(forwarded.status, 200, "{}", forwarded.body);
}

#[test]
fn forwarded_requests_with_auth_enabled_still_require_credentials() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "note.md", "# Note\n");
    let server = TestServer::start_with_env(dir.path(), &[("MICA_API_TOKEN", "secret123")]);
    let headers = [("X-Forwarded-For", "203.0.113.9")];
    let anonymous = send(server.port, "GET", "/api/notes", &headers, None);
    assert_eq!(anonymous.status, 401, "{}", anonymous.body);
    let token = bearer_header("secret123");
    let authenticated = send(
        server.port,
        "GET",
        "/api/notes",
        &[
            ("X-Forwarded-For", "203.0.113.9"),
            ("Authorization", &token),
        ],
        None,
    );
    assert_eq!(authenticated.status, 200, "{}", authenticated.body);
    let forwarded_authenticated = send(
        server.port,
        "GET",
        "/api/notes",
        &[("Forwarded", "for=203.0.113.9"), ("Authorization", &token)],
        None,
    );
    assert_eq!(
        forwarded_authenticated.status, 200,
        "{}",
        forwarded_authenticated.body
    );
}

#[test]
fn non_loopback_allowed_host_requires_auth_or_trust_proxy() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "note.md", "# Note\n");
    let refused = mica_with_env(
        &["serve", "--root", dir_str(&dir)],
        &[("MICA_ALLOWED_HOSTS", "notes.example")],
    );
    assert_eq!(refused.status.code(), Some(1));
    let err = stderr(&refused);
    assert!(
        err.contains("non-loopback allowed host")
            && err.contains("notes.example")
            && err.contains("MICA_API_TOKEN")
            && err.contains("MICA_TRUST_PROXY"),
        "stderr: {err}"
    );

    let refused_cli = mica_with_env(
        &[
            "serve",
            "--root",
            dir_str(&dir),
            "--allowed-hosts",
            "100.64.0.5",
        ],
        &[],
    );
    assert_eq!(refused_cli.status.code(), Some(1));
    assert!(
        stderr(&refused_cli).contains("non-loopback allowed host"),
        "stderr: {}",
        stderr(&refused_cli)
    );

    let loopback = TestServer::start_with_env(
        dir.path(),
        &[("MICA_ALLOWED_HOSTS", "localhost,127.0.0.1,::1")],
    );
    let normal = send(loopback.port, "GET", "/api/notes", &[], None);
    assert_eq!(normal.status, 200, "{}", normal.body);
    drop(loopback);

    let trusted = TestServer::start_with_env(
        dir.path(),
        &[
            ("MICA_ALLOWED_HOSTS", "notes.example"),
            ("MICA_TRUST_PROXY", "1"),
        ],
    );
    let custom_host = send(
        trusted.port,
        "GET",
        "/api/notes",
        &[("Host", "notes.example")],
        None,
    );
    assert_eq!(custom_host.status, 200, "{}", custom_host.body);
}
