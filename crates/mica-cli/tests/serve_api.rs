//! HTTP integration tests for the index-backed `mica serve` API.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod common;

use std::path::Path;
use std::time::{Duration, Instant};

use common::{TestServer, http_get, write_file};
use serde_json::Value;
use tempfile::TempDir;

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

    write_file(dir.path(), ".mica/config.toml", "ignore = []\n");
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
