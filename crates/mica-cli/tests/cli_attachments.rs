//! End-to-end CLI tests for `mica attachments list|orphans`.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod common;

use std::fs;

use common::{dir_str, run, stdout, write_file};
use mica_core::AttachmentInfo;
use tempfile::TempDir;

fn seed_vault(root: &std::path::Path) {
    write_file(root, "assets/photo.png", "photo");
    write_file(root, "assets/orphan.png", "orphan");
    write_file(root, "index.md", "# Index\n\n![[assets/photo.png]]\n");
}

#[test]
fn attachments_list_supports_human_and_json_output() {
    let dir = TempDir::new().unwrap();
    seed_vault(dir.path());

    let human = run(&["attachments", "list", dir_str(&dir)]);
    let text = stdout(&human);
    assert!(text.contains("assets/photo.png"), "{text}");
    assert!(text.contains("assets/orphan.png"), "{text}");
    assert!(text.contains("referenced_by=index.md"), "{text}");

    let json = run(&["attachments", "list", dir_str(&dir), "--json"]);
    let items: Vec<AttachmentInfo> = serde_json::from_str(&stdout(&json)).unwrap();
    assert_eq!(items.len(), 2);
    assert_eq!(items[0].path, "assets/orphan.png");
    assert!(items[0].is_orphan);
    assert!(items[0].referenced_by.is_empty());
    assert_eq!(items[1].path, "assets/photo.png");
    assert_eq!(items[1].size, 5);
    assert_eq!(items[1].referenced_by.len(), 1);
    assert_eq!(items[1].referenced_by[0].as_str(), "index.md");
    assert!(!items[1].is_orphan);

    let empty_dir = TempDir::new().unwrap();
    let empty = run(&["attachments", "list", dir_str(&empty_dir)]);
    assert!(stdout(&empty).contains("no attachments"));
}

#[test]
fn attachments_orphans_returns_only_unreferenced_files() {
    let dir = TempDir::new().unwrap();
    seed_vault(dir.path());

    let human = run(&["attachments", "orphans", dir_str(&dir)]);
    let text = stdout(&human);
    assert!(text.contains("assets/orphan.png"), "{text}");
    assert!(!text.contains("assets/photo.png"), "{text}");

    let json = run(&["attachments", "orphans", dir_str(&dir), "--json"]);
    let items: Vec<AttachmentInfo> = serde_json::from_str(&stdout(&json)).unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].path, "assets/orphan.png");
    assert!(items[0].is_orphan);

    fs::remove_file(dir.path().join("assets/orphan.png")).unwrap();
    let none = run(&["attachments", "orphans", dir_str(&dir)]);
    assert!(stdout(&none).contains("no orphan attachments"));
}
