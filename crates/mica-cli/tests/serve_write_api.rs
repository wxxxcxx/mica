//! HTTP integration tests for the `mica serve` write endpoints.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod common;

use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::Duration;

use common::write_file;
use serde_json::{Value, json};
use tempfile::TempDir;

struct TestServer {
    child: Child,
    port: u16,
    _stdout: BufReader<std::process::ChildStdout>,
}

impl TestServer {
    fn start(root: &Path) -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_mica"))
            .args(["serve", "--port", "0", "--root", root.to_str().unwrap()])
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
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

    fn get(&self, path: &str) -> (u16, Value) {
        self.call("GET", path, None)
    }

    fn json(&self, path: &str) -> Value {
        let (status, value) = self.get(path);
        assert_eq!(status, 200, "GET {path} -> {value}");
        value
    }

    fn post(&self, path: &str, body: Value) -> (u16, Value) {
        self.call("POST", path, Some(body))
    }

    fn patch(&self, path: &str, body: Value) -> (u16, Value) {
        self.call("PATCH", path, Some(body))
    }

    fn call(&self, method: &str, path: &str, body: Option<Value>) -> (u16, Value) {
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

fn http_request(port: u16, method: &str, path: &str, body: Option<Value>) -> (u16, String, String) {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let payload = body
        .as_ref()
        .map(|value| value.to_string())
        .unwrap_or_default();
    let mut request =
        format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n");
    if body.is_some() {
        request.push_str("Content-Type: application/json\r\n");
    }
    request.push_str(&format!("Content-Length: {}\r\n\r\n", payload.len()));
    request.push_str(&payload);
    stream.write_all(request.as_bytes()).unwrap();
    let mut raw = Vec::new();
    stream.read_to_end(&mut raw).unwrap();
    let text = String::from_utf8_lossy(&raw).into_owned();
    let (head, body) = text.split_once("\r\n\r\n").unwrap_or((&text, ""));
    let status = head
        .split_whitespace()
        .nth(1)
        .and_then(|code| code.parse().ok())
        .unwrap_or(0);
    let lowercase_head = head.to_ascii_lowercase();
    let chunked = lowercase_head.contains("transfer-encoding: chunked");
    let body = if chunked {
        decode_chunked(body)
    } else {
        body.to_owned()
    };
    (status, lowercase_head, body)
}

fn decode_chunked(raw: &str) -> String {
    let mut out = String::new();
    let mut rest = raw;
    while let Some((size_line, tail)) = rest.split_once("\r\n") {
        let Ok(size) = usize::from_str_radix(size_line.trim(), 16) else {
            break;
        };
        if size == 0 {
            break;
        }
        if tail.len() < size {
            out.push_str(tail);
            break;
        }
        out.push_str(&tail[..size]);
        rest = tail[size..].strip_prefix("\r\n").unwrap_or(&tail[size..]);
    }
    out
}

fn read(root: &Path, rel: &str) -> String {
    fs::read_to_string(root.join(rel)).unwrap()
}

#[test]
fn create_note_returns_201_is_immediately_visible_and_rejects_conflicts() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "seed.md", "# Seed\n");
    let server = TestServer::start(dir.path());

    let (status, created) = server.post(
        "/api/notes",
        json!({
            "title": "Fresh Note",
            "path": "fresh.md",
            "tags": ["api"],
            "aliases": ["fn"],
            "format": "yaml",
            "body": "Hello from the API.",
            "date": "2024-01-02"
        }),
    );
    assert_eq!(status, 201, "created: {created}");
    assert_eq!(created["path"], "fresh.md");
    assert_eq!(created["title"], "Fresh Note");
    assert_eq!(created["tags"], json!(["api"]));
    assert_eq!(created["aliases"], json!(["fn"]));

    let notes = server.json("/api/notes");
    assert!(
        notes
            .as_array()
            .unwrap()
            .iter()
            .any(|note| note["path"] == "fresh.md")
    );
    let detail = server.json("/api/note/fresh.md");
    assert!(
        detail["content"]
            .as_str()
            .unwrap()
            .contains("Hello from the API.")
    );
    let on_disk = read(dir.path(), "fresh.md");
    assert!(on_disk.contains("title: Fresh Note"), "{on_disk}");
    assert!(on_disk.contains("Hello from the API."), "{on_disk}");

    let (status, conflict) =
        server.post("/api/notes", json!({"title": "Again", "path": "fresh.md"}));
    assert_eq!(status, 409, "conflict: {conflict}");
    assert_eq!(read(dir.path(), "fresh.md"), on_disk);

    let (status, _) = server.post(
        "/api/notes",
        json!({"title": "Bad Path", "path": "notes/bad.txt"}),
    );
    assert_eq!(status, 400);
    let (status, _) = server.post(
        "/api/notes",
        json!({"title": "Escape", "path": "../escape.md"}),
    );
    assert_eq!(status, 400);
    let (status, _) = server.post(
        "/api/notes",
        json!({"title": "Bad Format", "path": "bad.md", "format": "xml"}),
    );
    assert_eq!(status, 400);
    assert!(!dir.path().join("bad.md").exists());
    assert!(!dir.path().join("../escape.md").exists());
}

#[test]
fn patch_note_updates_toml_preserving_comments_and_guards_partial_writes() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "toml.md",
        concat!(
            "+++\n",
            "# keep this comment\n",
            "title = \"Toml Note\"\n",
            "tags = [\"old\"]\n",
            "+++\n\n",
            "# Toml Note\n\n",
            "- [ ] First task\n",
            "- [x] Second task\n\n",
            "Body tail.\n",
        ),
    );
    write_file(
        dir.path(),
        "guard.md",
        "---\ntitle: Guard\n---\n\n# Guard\n\n- [ ] only\n",
    );
    write_file(dir.path(), "broken.md", "---\ntitle: Broken\n");
    let server = TestServer::start(dir.path());

    let (status, detail) = server.patch(
        "/api/note/toml.md",
        json!({
            "frontmatter": {
                "add_tags": ["new"],
                "set_extra": {"priority": 3}
            },
            "toggle_task": {"index": 0},
            "append": "Appended from PATCH."
        }),
    );
    assert_eq!(status, 200, "patch: {detail}");
    assert_eq!(detail["path"], "toml.md");
    assert!(detail["tags"].as_array().unwrap().contains(&json!("new")));
    assert!(detail["tags"].as_array().unwrap().contains(&json!("old")));
    assert_eq!(detail["tasks"][0]["checked"], true);
    assert_eq!(detail["tasks"][1]["checked"], true);
    assert!(
        detail["content"]
            .as_str()
            .unwrap()
            .contains("Appended from PATCH.")
    );
    let on_disk = read(dir.path(), "toml.md");
    assert!(on_disk.starts_with("+++\n"), "{on_disk}");
    assert!(on_disk.contains("# keep this comment"), "{on_disk}");
    assert!(on_disk.contains("\"new\""), "{on_disk}");
    assert!(on_disk.contains("priority = 3"), "{on_disk}");
    assert!(on_disk.contains("- [x] First task"), "{on_disk}");
    assert!(on_disk.contains("Appended from PATCH."), "{on_disk}");

    let (status, _) = server.patch("/api/note/toml.md", json!({}));
    assert_eq!(status, 400);

    let guard_before = read(dir.path(), "guard.md");
    let (status, body) = server.patch(
        "/api/note/guard.md",
        json!({
            "frontmatter": {"title": "Changed"},
            "toggle_task": {"index": 9}
        }),
    );
    assert_eq!(status, 400, "out of range: {body}");
    assert_eq!(read(dir.path(), "guard.md"), guard_before);
    assert!(!guard_before.contains("Changed"));

    let broken_before = read(dir.path(), "broken.md");
    let (status, body) = server.patch(
        "/api/note/broken.md",
        json!({"frontmatter": {"title": "X"}}),
    );
    assert_eq!(status, 400, "malformed: {body}");
    assert_eq!(read(dir.path(), "broken.md"), broken_before);

    let (status, _) = server.patch("/api/note/missing.md", json!({"append": "text"}));
    assert_eq!(status, 404);
    let (status, _) = server.patch("/api/note/missing.md", json!({"toggle_task": {"index": 0}}));
    assert_eq!(status, 404);
    let (status, _) = server.patch("/api/note/plain.txt", json!({"append": "x"}));
    assert_eq!(status, 400);
}

#[test]
fn rename_plans_dry_run_executes_and_rewrites_links() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "rust.md", "# Rust Ownership\n\nOwnership.\n");
    write_file(
        dir.path(),
        "graph.md",
        "# 知识图谱\n\nSee [[rust|Rust 笔记]] for details.\n",
    );
    let server = TestServer::start(dir.path());
    let rust_before = read(dir.path(), "rust.md");
    let graph_before = read(dir.path(), "graph.md");

    let (status, plan) = server.post(
        "/api/rename",
        json!({"from": "rust.md", "to": "rust-lang.md", "dry_run": true}),
    );
    assert_eq!(status, 200, "plan: {plan}");
    assert_eq!(plan["from"], "rust.md");
    assert_eq!(plan["to"], "rust-lang.md");
    let edits = plan["link_edits"].as_array().unwrap();
    assert_eq!(edits.len(), 1);
    assert_eq!(edits[0]["source_id"], "graph.md");
    assert_eq!(edits[0]["old_target"], "rust");
    assert_eq!(edits[0]["new_target"], "rust-lang");
    assert!(plan["ambiguous_blockers"].as_array().unwrap().is_empty());
    assert_eq!(read(dir.path(), "rust.md"), rust_before);
    assert_eq!(read(dir.path(), "graph.md"), graph_before);
    assert!(!dir.path().join("rust-lang.md").exists());

    let (status, report) = server.post(
        "/api/rename",
        json!({"from": "rust.md", "to": "rust-lang.md"}),
    );
    assert_eq!(status, 200, "report: {report}");
    assert_eq!(report["from"], "rust.md");
    assert_eq!(report["to"], "rust-lang.md");
    assert_eq!(report["rewritten_links"], 1);
    assert_eq!(report["updated_notes"], json!(["graph.md"]));
    assert!(!dir.path().join("rust.md").exists());
    assert!(dir.path().join("rust-lang.md").exists());
    assert!(read(dir.path(), "graph.md").contains("[[rust-lang|Rust 笔记]]"));

    let audit = server.json("/api/audit");
    assert_eq!(audit["summary"]["broken_link_count"], 0);
    assert_eq!(audit["summary"]["ambiguous_link_count"], 0);

    let target_before = read(dir.path(), "rust-lang.md");
    let graph_before = read(dir.path(), "graph.md");
    let (status, body) = server.post(
        "/api/rename",
        json!({"from": "graph.md", "to": "rust-lang.md"}),
    );
    assert_eq!(status, 409, "existing target: {body}");
    assert!(dir.path().join("graph.md").exists());
    assert_eq!(read(dir.path(), "rust-lang.md"), target_before);
    assert_eq!(read(dir.path(), "graph.md"), graph_before);

    let (status, _) = server.post(
        "/api/rename",
        json!({"from": "graph.md", "to": "graph.txt"}),
    );
    assert_eq!(status, 400);
}

#[test]
fn rename_refuses_ambiguous_links_with_409_and_no_disk_changes() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "a/dup.md", "# Dup A\n");
    write_file(dir.path(), "b/dup.md", "# Dup B\n");
    write_file(dir.path(), "source.md", "# Source\n\n[[dup]]\n");
    let server = TestServer::start(dir.path());
    let source_before = read(dir.path(), "source.md");

    let (status, plan) = server.post(
        "/api/rename",
        json!({"from": "a/dup.md", "to": "a/renamed.md", "dry_run": true}),
    );
    assert_eq!(status, 200, "plan: {plan}");
    assert_eq!(plan["ambiguous_blockers"].as_array().unwrap().len(), 1);

    let (status, body) = server.post(
        "/api/rename",
        json!({"from": "a/dup.md", "to": "a/renamed.md"}),
    );
    assert_eq!(status, 409, "conflict: {body}");
    assert!(dir.path().join("a/dup.md").exists());
    assert!(!dir.path().join("a/renamed.md").exists());
    assert_eq!(read(dir.path(), "source.md"), source_before);
    assert!(dir.path().join("b/dup.md").exists());
}
