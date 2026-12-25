//! HTTP integration tests for template endpoints and template-backed note creation.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod common;

use std::fs;
use std::path::Path;
use std::time::SystemTime;

use common::{TestServer, write_file};
use serde_json::{Value, json};
use tempfile::TempDir;

fn read(root: &Path, rel: &str) -> String {
    fs::read_to_string(root.join(rel)).unwrap()
}

fn seed_vault(root: &Path) {
    write_file(
        root,
        ".mica/templates/daily.md",
        concat!(
            "---\n",
            "title_format: \"{{date}} {{weekday}}\"\n",
            "tags: [daily]\n",
            "icon: 📝\n",
            "created: 2020-01-01\n",
            "updated: 2020-01-02\n",
            "---\n\n",
            "# {{title}}\n\n",
            "{{folder}} {{clipboard}}\n",
            "{{cursor}}Tail\n",
        ),
    );
    write_file(
        root,
        "seed.md",
        "---\ntitle: Seed\ntags: [src]\ncreated: 2020-01-01T00:00:00Z\nupdated: 2020-01-02T00:00:00Z\n---\n\n# Seed\n",
    );
}

#[test]
fn template_routes_list_show_save_and_errors() {
    let dir = TempDir::new().unwrap();
    seed_vault(dir.path());
    let server = TestServer::start(dir.path());

    let (status, listed) = server.get("/api/templates");
    assert_eq!(status, 200, "listed: {listed}");
    let items = listed.as_array().unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0]["name"], "daily");
    assert_eq!(items[0]["path"], ".mica/templates/daily.md");
    assert_eq!(items[0]["title_format"], "{{date}} {{weekday}}");
    assert_eq!(items[0]["tags"], json!(["daily"]));
    assert_eq!(items[0]["icon"], "📝");

    let (status, detail) = server.get("/api/templates/daily");
    assert_eq!(status, 200, "detail: {detail}");
    assert_eq!(detail["name"], "daily");
    assert!(detail["content"].as_str().unwrap().contains("# {{title}}"));
    let (status, missing) = server.get("/api/templates/missing");
    assert_eq!(status, 404, "missing: {missing}");

    let (status, saved) = server.post(
        "/api/templates",
        json!({"from_note": "seed.md", "name": "saved"}),
    );
    assert_eq!(status, 201, "saved: {saved}");
    assert_eq!(saved["name"], "saved");
    assert_eq!(saved["path"], ".mica/templates/saved.md");
    assert_eq!(saved["tags"], json!(["src"]));
    let raw = read(dir.path(), ".mica/templates/saved.md");
    assert!(!raw.contains("created"), "{raw}");
    assert!(!raw.contains("updated"), "{raw}");
    assert!(raw.contains("tags:"), "{raw}");

    let (status, duplicate) = server.post(
        "/api/templates",
        json!({"from_note": "seed.md", "name": "saved"}),
    );
    assert_eq!(status, 409, "duplicate: {duplicate}");
    let (status, unknown) = server.post(
        "/api/templates",
        json!({"from_note": "seed.md", "name": "x", "extra": true}),
    );
    assert_eq!(status, 400, "unknown field: {unknown}");
    let (status, _) = server.post(
        "/api/templates",
        json!({"from_note": "missing.md", "name": "x"}),
    );
    assert_eq!(status, 404);
    let (status, _) = server.post(
        "/api/templates",
        json!({"from_note": "seed.txt", "name": "x"}),
    );
    assert_eq!(status, 400);

    let (status, folders) = server.get("/api/folders");
    assert_eq!(status, 200);
    assert!(
        !folders.as_array().unwrap().iter().any(|f| f
            .as_str()
            .is_some_and(|f| f == ".mica" || f.starts_with(".mica/"))),
        "folders: {folders}"
    );
    let (status, notes) = server.get("/api/notes");
    assert_eq!(status, 200);
    assert!(
        notes
            .as_array()
            .unwrap()
            .iter()
            .all(|note| note["path"] != ".mica/templates/daily.md")
    );
}

#[test]
fn create_note_with_template_returns_cursor_offset_and_merges_fields() {
    let dir = TempDir::new().unwrap();
    seed_vault(dir.path());
    let server = TestServer::start(dir.path());

    let before = mica_core::system_time_to_iso8601(SystemTime::now());
    let (status, created) = server.post(
        "/api/notes",
        json!({
            "template": "daily",
            "folder": "journal",
            "clipboard": "clip text",
            "locale": "zh",
            "tz_offset_minutes": 480
        }),
    );
    let after = mica_core::system_time_to_iso8601(SystemTime::now());
    assert_eq!(status, 201, "created: {created}");
    let path = created["path"].as_str().unwrap().to_owned();
    assert!(path.starts_with("journal/"), "{created}");
    assert_eq!(created["tags"], json!(["daily"]));
    assert_eq!(created["icon"], "📝");
    let title = created["title"].as_str().unwrap();
    assert!(title.contains("星期"), "{created}");
    let offset = created["cursor_offset"].as_u64().unwrap() as usize;

    let detail = server.json(&format!("/api/note/{path}"));
    let content = detail["content"].as_str().unwrap();
    assert!(content.contains("clip text"), "{content}");
    assert!(content.contains("journal"), "{content}");
    assert!(!content.contains("title_format"), "{content}");
    assert!(!content.contains("2020-01-01"), "{content}");
    let created_line = content
        .lines()
        .find_map(|line| line.strip_prefix("created: "))
        .unwrap();
    assert!(
        created_line >= before.as_str() && created_line <= after.as_str(),
        "created {created_line} should be UTC within {before}..{after}"
    );
    let updated_line = content
        .lines()
        .find_map(|line| line.strip_prefix("updated: "))
        .unwrap();
    assert_eq!(updated_line, created_line);
    assert_eq!(content.encode_utf16().nth(offset), Some(u16::from(b'T')));

    let (status, explicit) = server.post(
        "/api/notes",
        json!({
            "title": "Explicit Title",
            "template": "daily",
            "path": "explicit.md"
        }),
    );
    assert_eq!(status, 201, "explicit: {explicit}");
    assert_eq!(explicit["title"], "Explicit Title");
    assert!(explicit["cursor_offset"].is_number());

    let (status, missing) = server.post(
        "/api/notes",
        json!({"title": "Nope", "template": "missing"}),
    );
    assert_eq!(status, 404, "missing template: {missing}");
    let (status, _) = server.post("/api/notes", json!({"template": "daily"}));
    assert_eq!(status, 201);

    let (status, plain) = server.post("/api/notes", json!({"title": "Plain", "path": "plain.md"}));
    assert_eq!(status, 201, "plain: {plain}");
    assert!(plain.get("cursor_offset").is_none(), "plain: {plain}");
    let _: Value = plain;
}

#[test]
fn template_delete_goes_to_trash_and_uppercase_extension_is_served() {
    let dir = TempDir::new().unwrap();
    seed_vault(dir.path());
    write_file(dir.path(), ".mica/templates/upper.MD", "# Upper\n");
    let server = TestServer::start(dir.path());

    let (status, listed) = server.get("/api/templates");
    assert_eq!(status, 200, "listed: {listed}");
    assert!(
        listed
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["name"] == "upper" && item["path"] == ".mica/templates/upper.MD"),
        "listed: {listed}"
    );
    let (status, detail) = server.get("/api/templates/upper.md");
    assert_eq!(status, 200, "upper.md: {detail}");
    assert_eq!(detail["name"], "upper");

    let (status, deleted) = server.call("DELETE", "/api/templates/upper.md", None);
    assert_eq!(status, 200, "deleted: {deleted}");
    assert_eq!(
        deleted["entry"]["original_path"],
        ".mica/templates/upper.MD"
    );
    let (_, listed) = server.get("/api/templates");
    assert!(
        listed
            .as_array()
            .unwrap()
            .iter()
            .all(|item| item["name"] != "upper"),
        "listed: {listed}"
    );
    let (_, trash) = server.get("/api/trash");
    assert!(
        trash
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["original_path"] == ".mica/templates/upper.MD"),
        "trash: {trash}"
    );

    let (status, _) = server.post(
        "/api/notes",
        json!({"title": "Bad TZ", "template": "daily", "tz_offset_minutes": 9999}),
    );
    assert_eq!(status, 400);
}
