//! Integration tests for degraded single-file failures and template index guards.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod common;

use std::fs;

use common::{TestServer, dir_str, run, stdout, write_file};
use serde_json::Value;
use tempfile::TempDir;

#[test]
fn non_utf8_note_is_skipped_by_serve_and_cli_with_diagnostic() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "good.md", "# Good\n\nUnique okapi token.\n");
    fs::write(root.join("bad.md"), [0xff_u8, 0xfe, 0xfd]).unwrap();
    let server = TestServer::start(root);

    let notes = server.json("/api/notes");
    let paths: Vec<&str> = notes
        .as_array()
        .unwrap()
        .iter()
        .map(|note| note["path"].as_str().unwrap())
        .collect();
    assert_eq!(paths, vec!["good.md"]);
    let hits = server.json("/api/search?q=okapi");
    assert_eq!(hits.as_array().unwrap().len(), 1);
    let status = server.json("/api/index");
    let diagnostics = status["diagnostics"].as_array().unwrap();
    assert!(
        diagnostics
            .iter()
            .any(|entry| entry["path"] == "bad.md" && entry["message"].is_string()),
        "status: {status}"
    );

    let search = run(&["search", "okapi", dir_str(&dir), "--json"]);
    let hits: Value = serde_json::from_str(&stdout(&search)).unwrap();
    assert_eq!(hits.as_array().unwrap().len(), 1);
    let audit = run(&["audit", dir_str(&dir), "--json"]);
    let report: Value = serde_json::from_str(&stdout(&audit)).unwrap();
    assert!(
        report["file_diagnostics"]
            .as_array()
            .is_some_and(|items| items.iter().any(|entry| entry["path"] == "bad.md")),
        "audit: {report}"
    );
}

#[test]
fn notes_created_in_templates_folder_are_not_indexed() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "seed.md", "# Seed\n");
    let server = TestServer::start(root);

    let (status, created) = server.post(
        "/api/notes",
        serde_json::json!({"title": "Template Only", "folder": "templates"}),
    );
    assert_eq!(status, 201, "created: {created}");
    assert_eq!(created["path"], "templates/template-only.md");
    assert_eq!(created["title"], "Template Only");

    let hits = server.json("/api/search?q=Template");
    assert!(
        hits.as_array().is_some_and(|items| items
            .iter()
            .all(|hit| hit["path"] != "templates/template-only.md")),
        "hits: {hits}"
    );
    let graph = server.json("/api/graph");
    assert!(
        graph["nodes"].as_array().is_some_and(|nodes| nodes
            .iter()
            .all(|node| node["id"] != "templates/template-only.md")),
        "graph: {graph}"
    );
    let audit = server.json("/api/audit");
    assert_eq!(audit["summary"]["total_notes"], 1, "audit: {audit}");
    assert!(
        audit["orphan_notes"]
            .as_array()
            .is_some_and(|items| items.iter().all(|id| id != "templates/template-only.md")),
        "audit: {audit}"
    );
}
