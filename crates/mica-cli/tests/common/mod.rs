//! Shared helpers for mica CLI integration tests.
#![allow(dead_code)]

use std::fs;
use std::path::Path;
use std::process::{Command, Output};

use tempfile::TempDir;

/// Auth and remote env vars that tests must not inherit from the host shell.
const ISOLATED_ENV: &[&str] = &[
    "MICA_SERVER",
    "MICA_API_TOKEN",
    "MICA_USERNAME",
    "MICA_NICKNAME",
    "MICA_PASSWORD",
    "MICA_AUTH_USERNAME",
    "MICA_AUTH_NICKNAME",
    "MICA_AUTH_PASSWORD",
    "MICA_ALLOWED_HOSTS",
    "MICA_TRUST_PROXY",
    "MICA_SEARCH_ALIASES",
    "MICA_SEARCH_TAGS",
    "MICA_SEARCH_ATTACHMENTS",
    "MICA_ATTACHMENTS_PASTE_IMAGE",
    "MICA_ATTACHMENTS_DIR",
    "MICA_TEMPLATES_DIR",
    "MICA_HISTORY_REMOTE",
    "MICA_HISTORY_AUTO_PUSH",
    "MICA_HISTORY_AUTO_COMMIT",
    "MICA_TIMEZONE",
    "MICA_LOCALE",
];

pub fn mica(args: &[&str]) -> Output {
    let mut command = Command::new(env!("CARGO_BIN_EXE_mica"));
    command.args(args);
    for key in ISOLATED_ENV {
        command.env_remove(key);
    }
    command.output().unwrap()
}

pub fn mica_with_env(args: &[&str], envs: &[(&str, &str)]) -> Output {
    let mut command = Command::new(env!("CARGO_BIN_EXE_mica"));
    command.args(args);
    for key in ISOLATED_ENV {
        command.env_remove(key);
    }
    for (key, value) in envs {
        command.env(key, value);
    }
    command.output().unwrap()
}

pub fn run(args: &[&str]) -> Output {
    let output = mica(args);
    assert!(
        output.status.success(),
        "command {args:?} failed: status={:?}\nstdout={}\nstderr={}",
        output.status.code(),
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    output
}

pub fn stdout(output: &Output) -> String {
    String::from_utf8_lossy(&output.stdout).into_owned()
}

pub fn stderr(output: &Output) -> String {
    String::from_utf8_lossy(&output.stderr).into_owned()
}

pub fn write_file(root: &Path, rel: &str, content: &str) {
    let path = root.join(rel);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(path, content).unwrap();
}

pub fn dir_str(dir: &TempDir) -> &str {
    dir.path().to_str().unwrap()
}

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::process::{Child, Stdio};
use std::time::Duration;

use serde_json::Value;

/// Spawned `mica serve` process bound to an ephemeral port.
pub struct TestServer {
    child: Child,
    pub port: u16,
    _stdout: BufReader<std::process::ChildStdout>,
}

impl TestServer {
    pub fn start(root: &Path) -> Self {
        Self::start_with_args_env(root, &[], &[])
    }

    pub fn start_with_env(root: &Path, envs: &[(&str, &str)]) -> Self {
        Self::start_with_args_env(root, &[], envs)
    }

    pub fn start_with_args(root: &Path, args: &[&str]) -> Self {
        Self::start_with_args_env(root, args, &[])
    }

    fn start_with_args_env(root: &Path, args: &[&str], envs: &[(&str, &str)]) -> Self {
        let mut command = Command::new(env!("CARGO_BIN_EXE_mica"));
        command
            .arg("serve")
            .args(args)
            .args(["--port", "0", "--root", root.to_str().unwrap()])
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        for key in ISOLATED_ENV {
            command.env_remove(key);
        }
        for (key, value) in envs {
            command.env(key, value);
        }
        let mut child = command.spawn().unwrap();
        let stdout = child.stdout.take().unwrap();
        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        reader.read_line(&mut line).unwrap();
        assert!(line.contains("Mica serving"), "stdout: {line}");
        let addr = line.trim().rsplit("http://").next().unwrap();
        let port = addr.rsplit(':').next().unwrap().parse().unwrap();
        Self {
            child,
            port,
            _stdout: reader,
        }
    }

    pub fn get(&self, path: &str) -> (u16, Value) {
        self.call("GET", path, None)
    }

    pub fn json(&self, path: &str) -> Value {
        let (status, value) = self.get(path);
        assert_eq!(status, 200, "GET {path} -> {value}");
        value
    }

    pub fn post(&self, path: &str, body: Value) -> (u16, Value) {
        self.call("POST", path, Some(body))
    }

    pub fn patch(&self, path: &str, body: Value) -> (u16, Value) {
        self.call("PATCH", path, Some(body))
    }

    pub fn call(&self, method: &str, path: &str, body: Option<Value>) -> (u16, Value) {
        let (status, _headers, text) = http_request(self.port, method, path, body);
        let value = if text.is_empty() {
            Value::Null
        } else {
            serde_json::from_str(&text).unwrap_or(Value::String(text))
        };
        (status, value)
    }
}

impl Drop for TestServer {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub fn http_get(port: u16, path: &str) -> (u16, String, String) {
    http_request(port, "GET", path, None)
}

pub fn http_request(
    port: u16,
    method: &str,
    path: &str,
    body: Option<Value>,
) -> (u16, String, String) {
    let payload = body
        .as_ref()
        .map(|value| value.to_string())
        .unwrap_or_default();
    let content_type = body.as_ref().map(|_| "application/json");
    let (status, head, body) =
        http_request_raw(port, method, path, content_type, payload.as_bytes());
    (status, head, String::from_utf8_lossy(&body).into_owned())
}

/// Send a raw HTTP request with an explicit content type and byte body.
pub fn http_request_raw(
    port: u16,
    method: &str,
    path: &str,
    content_type: Option<&str>,
    payload: &[u8],
) -> (u16, String, Vec<u8>) {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(30)))
        .unwrap();
    let mut request =
        format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n");
    if let Some(content_type) = content_type {
        request.push_str(&format!("Content-Type: {content_type}\r\n"));
    }
    request.push_str(&format!("Content-Length: {}\r\n\r\n", payload.len()));
    stream.write_all(request.as_bytes()).unwrap();
    stream.write_all(payload).unwrap();
    let mut raw = Vec::new();
    stream.read_to_end(&mut raw).unwrap();
    let Some(split) = raw.windows(4).position(|window| window == b"\r\n\r\n") else {
        return (0, String::new(), Vec::new());
    };
    let head = String::from_utf8_lossy(&raw[..split]).into_owned();
    let lowercase_head = head.to_ascii_lowercase();
    let body = &raw[split + 4..];
    let body = if lowercase_head.contains("transfer-encoding: chunked") {
        decode_chunked_bytes(body)
    } else {
        body.to_vec()
    };
    let status = head
        .split_whitespace()
        .nth(1)
        .and_then(|code| code.parse().ok())
        .unwrap_or(0);
    (status, lowercase_head, body)
}

fn decode_chunked_bytes(raw: &[u8]) -> Vec<u8> {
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
