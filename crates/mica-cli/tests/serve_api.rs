//! HTTP integration tests for the index-backed `mica serve` API.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod common;

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use common::write_file;
use serde_json::Value;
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

    fn get(&self, path: &str) -> (u16, String) {
        let (status, _headers, body) = http_get(self.port, path);
        (status, body)
    }

    fn json(&self, path: &str) -> Value {
        let (status, headers, body) = http_get(self.port, path);
        assert_eq!(status, 200, "GET {path} body={body}");
        assert!(
            headers.contains("application/json"),
            "GET {path} headers={headers}"
        );
        serde_json::from_str(&body).unwrap()
    }
}

impl Drop for TestServer {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn http_get(port: u16, path: &str) -> (u16, String, String) {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let request =
        format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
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

fn encode(input: &str) -> String {
    let mut out = String::new();
    for byte in input.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn search_fixture(root: &Path) {
    write_file(
        root,
        "rust.md",
        concat!(
            "# Rust Ownership\n\n",
            "Ownership and borrowing keep memory safe.\n\n",
            "#rust #systems\n",
        ),
    );
    write_file(
        root,
        "graph.md",
        concat!(
            "# 知识图谱\n\n",
            "知识图谱是把实体连接起来的网络，支持 [[rust|Rust 笔记]]。\n\n",
            "#rust #graph\n",
        ),
    );
    write_file(
        root,
        "other.md",
        "# Unrelated\n\nNothing to see and the end.\n\n#misc\n",
    );
}

fn wait_until(server: &TestServer, path: &str, check: impl Fn(&Value) -> bool) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while Instant::now() < deadline {
        let value = server.json(path);
        if check(&value) {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    panic!("condition not met for {path} in time");
}

#[test]
fn notes_and_note_detail_support_filters_and_alias_backlinks() {
    let dir = TempDir::new().unwrap();
    search_fixture(dir.path());
    let server = TestServer::start(dir.path());

    let notes = server.json("/api/notes");
    let paths: Vec<&str> = notes
        .as_array()
        .unwrap()
        .iter()
        .map(|note| note["path"].as_str().unwrap())
        .collect();
    assert_eq!(paths, vec!["graph.md", "other.md", "rust.md"]);
    assert_eq!(notes[0]["title"], "知识图谱");
    assert_eq!(notes[0]["links"], serde_json::json!(["rust"]));
    assert!(notes[0]["created"].is_string());
    assert!(notes[0]["dates"].is_array());

    let tagged = server.json("/api/notes?tag=rust");
    assert_eq!(tagged.as_array().unwrap().len(), 2);
    let limited = server.json("/api/notes?limit=1&sort=title");
    assert_eq!(limited.as_array().unwrap().len(), 1);
    let prefixed = server.json("/api/notes?path_prefix=rust");
    assert_eq!(prefixed.as_array().unwrap().len(), 1);
    let empty_tag = server.json("/api/notes?tag=");
    assert_eq!(empty_tag.as_array().unwrap().len(), 3);

    let detail = server.json("/api/note/rust.md");
    assert_eq!(detail["path"], "rust.md");
    assert_eq!(detail["title"], "Rust Ownership");
    assert!(detail["content"].as_str().unwrap().contains("borrowing"));
    assert_eq!(detail["backlinks"], serde_json::json!(["graph.md"]));
    assert!(detail["outgoing_links"].is_array());
    assert!(detail["headings"].is_array());
    assert!(detail["tasks"].is_array());

    let (status, _) = server.get("/api/note/missing.md");
    assert_eq!(status, 404);
    let normalized = server.json("/api/note/./rust.md");
    assert_eq!(normalized["path"], "rust.md");
}

#[test]
fn search_supports_fts_chinese_fuzzy_and_tag_filters() {
    let dir = TempDir::new().unwrap();
    search_fixture(dir.path());
    let server = TestServer::start(dir.path());

    let hits = server.json("/api/search?q=ownership");
    let hits = hits.as_array().unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0]["path"], "rust.md");
    assert_eq!(hits[0]["title"], "Rust Ownership");
    assert!(hits[0]["score"].is_number());
    assert!(hits[0]["snippet"].as_str().unwrap().contains("Ownership"));

    let cjk = server.json(&format!("/api/search?q={}", encode("知识")));
    let cjk = cjk.as_array().unwrap();
    assert_eq!(cjk.len(), 1);
    assert_eq!(cjk[0]["path"], "graph.md");
    let snippet = cjk[0]["snippet"].as_str().unwrap();
    assert!(snippet.contains("知识图谱"), "snippet: {snippet}");
    assert!(!snippet.contains("知识 识图"), "snippet: {snippet}");

    let tagged = server.json("/api/search?q=ownership&tag=systems");
    assert_eq!(tagged.as_array().unwrap().len(), 1);
    let excluded = server.json("/api/search?q=ownership&tag=graph");
    assert!(excluded.as_array().unwrap().is_empty());

    let fuzzy = server.json("/api/search?q=grph&mode=fuzzy");
    let fuzzy = fuzzy.as_array().unwrap();
    assert_eq!(fuzzy[0]["path"], "graph.md");
    assert!(fuzzy[0]["snippet"].is_null());
    let fuzzy_tagged = server.json("/api/search?q=grph&mode=fuzzy&tag=misc");
    assert!(fuzzy_tagged.as_array().unwrap().is_empty());

    let (status, _) = server.get("/api/search?q=ownership&mode=bogus");
    assert_eq!(status, 400);
}

#[test]
fn tags_graph_and_audit_reflect_the_index() {
    let dir = TempDir::new().unwrap();
    search_fixture(dir.path());
    write_file(dir.path(), "orphan.md", "# Orphan\n\n[[missing]]\n");
    let server = TestServer::start(dir.path());

    let tags = server.json("/api/tags");
    assert_eq!(tags["rust"], 2);
    assert_eq!(tags["graph"], 1);
    assert_eq!(tags["misc"], 1);

    let graph = server.json("/api/graph");
    assert_eq!(graph["nodes"].as_array().unwrap().len(), 4);
    let edges = graph["edges"].as_array().unwrap();
    assert!(edges.iter().any(|edge| {
        edge["source"] == "graph.md" && edge["target"] == "rust.md" && edge["status"] == "resolved"
    }));

    let local = server.json("/api/graph?center=rust.md&depth=1");
    let ids: Vec<&str> = local["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|node| node["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, vec!["graph.md", "rust.md"]);

    let audit = server.json("/api/audit");
    assert_eq!(audit["summary"]["total_notes"], 4);
    assert_eq!(audit["summary"]["broken_link_count"], 1);
    assert_eq!(audit["broken_links"][0]["raw_target"], "missing");
}

#[test]
fn watcher_refreshes_index_after_new_note_is_written() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "seed.md", "# Seed\n\nInitial content.\n");
    let server = TestServer::start(dir.path());
    assert_eq!(server.json("/api/notes").as_array().unwrap().len(), 1);

    write_file(
        dir.path(),
        "fresh.md",
        "# Fresh Note\n\nUnique xylophone token here.\n\n#newtag\n",
    );

    wait_until(&server, "/api/notes", |notes| {
        notes
            .as_array()
            .unwrap()
            .iter()
            .any(|note| note["path"] == "fresh.md")
    });

    let hits = server.json("/api/search?q=xylophone");
    assert_eq!(hits.as_array().unwrap()[0]["path"], "fresh.md");
    let tags = server.json("/api/tags");
    assert_eq!(tags["newtag"], 1);
}

#[test]
fn watcher_reloads_config_and_restarts_watch() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), ".mica.toml", "ignore = [\"drafts\"]\n");
    write_file(dir.path(), "drafts/a.md", "# Draft A\n");
    write_file(dir.path(), "keep.md", "# Keep\n");
    let server = TestServer::start(dir.path());
    assert_eq!(server.json("/api/notes").as_array().unwrap().len(), 1);

    write_file(dir.path(), ".mica.toml", "ignore = []\n");
    wait_until(&server, "/api/notes", |notes| {
        notes
            .as_array()
            .unwrap()
            .iter()
            .any(|note| note["path"] == "drafts/a.md")
    });

    write_file(dir.path(), "drafts/b.md", "# Draft B\n");
    wait_until(&server, "/api/notes", |notes| {
        notes
            .as_array()
            .unwrap()
            .iter()
            .any(|note| note["path"] == "drafts/b.md")
    });
}

#[test]
fn static_assets_and_unknown_api_routes_fall_back_safely() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "note.md", "# Note\n");
    let server = TestServer::start(dir.path());

    let (status, headers, body) = http_get(server.port, "/");
    assert_eq!(status, 200);
    assert!(headers.contains("text/html"), "headers: {headers}");
    assert!(body.to_ascii_lowercase().contains("<html"), "body: {body}");

    let (status, headers, _) = http_get(server.port, "/missing.js");
    assert_eq!(status, 200);
    assert!(headers.contains("text/html"), "headers: {headers}");

    let (status, _) = server.get("/api/does-not-exist");
    assert_eq!(status, 404);
}
