//! End-to-end CLI tests for `mica capture`.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod common;

use std::fs;

use common::{dir_str, run, stdout};
use serde_json::Value;
use tempfile::TempDir;

#[test]
fn capture_json_and_text_modes_write_inbox_notes() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();

    let output = run(&["capture", "Quick thought", dir_str(&dir), "--json"]);
    let item: Value = serde_json::from_str(&stdout(&output)).unwrap();
    let id = item["id"].as_str().unwrap();
    let path = item["path"].as_str().unwrap();
    assert_eq!(path, format!("Inbox/{id}.md"));
    assert_eq!(item["title"], "Quick thought");
    assert_eq!(item["tags"], serde_json::json!([]));
    assert!(item["created"].as_str().unwrap().ends_with('Z'));
    let content = fs::read_to_string(root.join(path)).unwrap();
    assert!(content.contains("title: Quick thought"), "{content}");
    assert!(content.contains("created:"), "{content}");

    let human = run(&[
        "capture",
        "Another thought",
        dir_str(&dir),
        "--title",
        "Custom title",
        "--tag",
        "rust",
        "--tag",
        "inbox",
    ]);
    let text = stdout(&human);
    assert!(text.starts_with("captured Inbox/"), "{text}");
    assert!(text.trim().ends_with(".md"), "{text}");
    let rel = text.trim().strip_prefix("captured ").unwrap();
    let content = fs::read_to_string(root.join(rel)).unwrap();
    assert!(content.contains("title: Custom title"), "{content}");
    assert!(content.contains("rust"), "{content}");
    assert!(content.contains("inbox"), "{content}");
    assert!(root.join(rel).is_file());
}
