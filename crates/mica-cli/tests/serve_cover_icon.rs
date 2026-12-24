//! HTTP integration tests for first-class `cover` and `icon` fields.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod common;

use std::fs;
use std::path::Path;

use common::{TestServer, write_file};
use serde_json::json;
use tempfile::TempDir;

fn read(root: &Path, rel: &str) -> String {
    fs::read_to_string(root.join(rel)).unwrap()
}

#[test]
fn create_list_detail_and_patch_cover_and_icon() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "seed.md", "# Seed\n");
    let server = TestServer::start(dir.path());

    let (status, created) = server.post(
        "/api/notes",
        json!({
            "title": "Covered",
            "path": "covered.md",
            "cover": "attachments/cover.png",
            "icon": "🚀",
            "format": "yaml"
        }),
    );
    assert_eq!(status, 201, "created: {created}");
    assert_eq!(created["cover"], "attachments/cover.png");
    assert_eq!(created["icon"], "🚀");

    let notes = server.json("/api/notes");
    let listed = notes
        .as_array()
        .unwrap()
        .iter()
        .find(|note| note["path"] == "covered.md")
        .unwrap();
    assert_eq!(listed["cover"], "attachments/cover.png");
    assert_eq!(listed["icon"], "🚀");

    let detail = server.json("/api/note/covered.md");
    assert_eq!(detail["cover"], "attachments/cover.png");
    assert_eq!(detail["icon"], "🚀");
    let on_disk = read(dir.path(), "covered.md");
    assert!(
        on_disk.contains("cover: attachments/cover.png"),
        "{on_disk}"
    );
    assert!(on_disk.contains("icon: 🚀"), "{on_disk}");

    let (status, patched) = server.patch(
        "/api/note/covered.md",
        json!({"frontmatter": {
            "cover": "attachments/new.png",
            "icon": "📌"
        }}),
    );
    assert_eq!(status, 200, "patched: {patched}");
    assert_eq!(patched["cover"], "attachments/new.png");
    assert_eq!(patched["icon"], "📌");

    let (status, cleared) = server.patch(
        "/api/note/covered.md",
        json!({"frontmatter": {"cover": null, "icon": null}}),
    );
    assert_eq!(status, 200, "cleared: {cleared}");
    assert_eq!(cleared["cover"], json!(null));
    assert_eq!(cleared["icon"], json!(null));
    let cleared_disk = read(dir.path(), "covered.md");
    assert!(!cleared_disk.contains("cover:"), "{cleared_disk}");
    assert!(!cleared_disk.contains("icon:"), "{cleared_disk}");
}

#[test]
fn patch_cover_null_deletes_and_empty_string_sets_empty_value() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "note.md",
        "---\ntitle: Note\ncover: assets/c.png\n---\n# Note\n",
    );
    let server = TestServer::start(dir.path());
    let (status, detail) = server.patch("/api/note/note.md", json!({"frontmatter": {"cover": ""}}));
    assert_eq!(status, 200, "{detail}");
    assert_eq!(detail["cover"], json!(""));
    let disk = read(dir.path(), "note.md");
    assert!(disk.contains("cover: ''"), "{disk}");
    let (status, detail) =
        server.patch("/api/note/note.md", json!({"frontmatter": {"cover": null}}));
    assert_eq!(status, 200, "{detail}");
    assert_eq!(detail["cover"], json!(null));
    assert!(!read(dir.path(), "note.md").contains("cover:"));
}
