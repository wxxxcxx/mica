//! HTTP integration tests for unlinked mention detection and conversion.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod common;

use std::fs;
use std::path::Path;

use common::{TestServer, write_file};
use serde_json::json;
use tempfile::TempDir;

fn mentions_fixture(root: &Path) {
    write_file(
        root,
        "target.md",
        "---\ntitle: Rust Lang\naliases: [锈蚀]\n---\n\n# Rust Lang\n",
    );
    write_file(
        root,
        "source.md",
        "---\ntitle: Source Note\n---\n\n# Source Note\n\nMention Rust Lang and 锈蚀 here.\n",
    );
}

#[test]
fn list_mentions_returns_unlinked_hits_and_404_for_missing_target() {
    let dir = TempDir::new().unwrap();
    mentions_fixture(dir.path());
    let server = TestServer::start(dir.path());

    let (status, mentions) = server.get("/api/mentions/target.md");
    assert_eq!(status, 200, "mentions: {mentions}");
    let items = mentions.as_array().unwrap();
    assert_eq!(items.len(), 2, "{mentions}");
    assert_eq!(items[0]["source_id"], "source.md");
    assert_eq!(items[0]["source_title"], "Source Note");
    assert_eq!(items[0]["target_id"], "target.md");
    assert_eq!(items[0]["matched_text"], "Rust Lang");
    assert_eq!(items[1]["matched_text"], "锈蚀");
    let snippet = items[0]["snippet"].as_str().unwrap();
    assert!(snippet.contains("Mention Rust Lang"), "{snippet}");
    assert!(!snippet.contains('\n'), "{snippet}");

    let (status, _) = server.get("/api/mentions/missing.md");
    assert_eq!(status, 404);
    let (status, _) = server.get("/api/mentions/a/../b.md");
    assert_eq!(status, 400);
}

#[test]
fn link_mention_converts_span_and_rejects_invalid_requests() {
    let dir = TempDir::new().unwrap();
    mentions_fixture(dir.path());
    let server = TestServer::start(dir.path());

    let (status, mentions) = server.get("/api/mentions/target.md");
    assert_eq!(status, 200, "mentions: {mentions}");
    let first = &mentions[0];
    let span = first["span"].clone();
    let source_before = fs::read_to_string(dir.path().join("source.md")).unwrap();
    let start = span["start"].as_u64().unwrap();
    let end = span["end"].as_u64().unwrap();
    assert_eq!(&source_before[start as usize..end as usize], "Rust Lang");

    let (status, report) = server.post(
        "/api/mentions/link/target.md",
        json!({"source_id": "source.md", "span": span}),
    );
    assert_eq!(status, 200, "report: {report}");
    assert_eq!(report["replacement"], "[[target|Rust Lang]]");
    assert_eq!(report["source_id"], "source.md");
    assert_eq!(report["target_id"], "target.md");
    let updated = fs::read_to_string(dir.path().join("source.md")).unwrap();
    assert!(
        updated.contains("Mention [[target|Rust Lang]] and 锈蚀 here."),
        "{updated}"
    );

    let (status, remaining) = server.get("/api/mentions/target.md");
    assert_eq!(status, 200);
    assert_eq!(remaining.as_array().unwrap().len(), 1, "{remaining}");

    let (status, _) = server.post(
        "/api/mentions/link/target.md",
        json!({"source_id": "source.md", "span": span}),
    );
    assert_eq!(status, 400);
    let (status, _) = server.post(
        "/api/mentions/link/target.md",
        json!({"source_id": "source.md", "span": {"start": 0, "end": 1}}),
    );
    assert_eq!(status, 400);
    let (status, _) = server.post(
        "/api/mentions/link/target.md",
        json!({"source_id": "source.md", "span": span, "extra": true}),
    );
    assert_eq!(status, 400);
    let (status, _) = server.post(
        "/api/mentions/link/missing.md",
        json!({"source_id": "source.md", "span": span}),
    );
    assert_eq!(status, 404);
    let (status, _) = server.post(
        "/api/mentions/link/target.md",
        json!({"source_id": "missing.md", "span": span}),
    );
    assert_eq!(status, 404);
    let (status, _) = server.post(
        "/api/mentions/link/target.md",
        json!({"source_id": "..", "span": span}),
    );
    assert_eq!(status, 400);
}
