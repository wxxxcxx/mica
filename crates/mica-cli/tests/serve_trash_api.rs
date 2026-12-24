//! HTTP integration tests for the `mica serve` trash endpoints.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod common;

use common::{TestServer, write_file};
use serde_json::json;
use tempfile::TempDir;

#[test]
fn delete_list_restore_and_conflict_flow() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "target.md", "# Target\n\nBody.\n");
    write_file(dir.path(), "source.md", "# Source\n\nSee [[target]].\n");
    let server = TestServer::start(dir.path());

    let (status, report) = server.call("DELETE", "/api/note/target.md", None);
    assert_eq!(status, 200, "delete: {report}");
    assert_eq!(report["entry"]["original_path"], "target.md");
    assert_eq!(report["entry"]["kind"], "note");
    assert_eq!(report["entry"]["title"], "Target");
    assert_eq!(report["backlink_count"], 1);
    let id = report["entry"]["id"].as_str().unwrap().to_owned();
    assert!(!dir.path().join("target.md").exists());

    let notes = server.json("/api/notes");
    assert!(
        notes
            .as_array()
            .unwrap()
            .iter()
            .all(|note| note["path"] != "target.md")
    );
    let trash = server.json("/api/trash");
    assert_eq!(trash.as_array().unwrap().len(), 1);
    assert_eq!(trash[0]["id"], id);
    assert_eq!(trash[0]["original_path"], "target.md");

    let (status, restored) = server.post(&format!("/api/trash/{id}/restore"), json!({}));
    assert_eq!(status, 200, "restore: {restored}");
    assert_eq!(restored["id"], id);
    assert_eq!(restored["restored_path"], "target.md");
    assert_eq!(restored["kind"], "note");
    assert!(dir.path().join("target.md").is_file());
    assert_eq!(server.json("/api/trash").as_array().unwrap().len(), 0);
    let notes = server.json("/api/notes");
    assert!(
        notes
            .as_array()
            .unwrap()
            .iter()
            .any(|note| note["path"] == "target.md")
    );

    // Delete again, recreate a conflicting destination, expect 409.
    let (status, again) = server.call("DELETE", "/api/note/target.md", None);
    assert_eq!(status, 200, "delete again: {again}");
    let conflict_id = again["entry"]["id"].as_str().unwrap().to_owned();
    write_file(dir.path(), "target.md", "# Blocking\n");
    let (status, conflict) = server.post(&format!("/api/trash/{conflict_id}/restore"), json!({}));
    assert_eq!(status, 409, "conflict: {conflict}");
    assert!(
        conflict
            .as_str()
            .unwrap()
            .contains("destination already exists")
    );
    assert_eq!(
        std::fs::read_to_string(dir.path().join("target.md")).unwrap(),
        "# Blocking\n"
    );

    let (status, missing) = server.call("DELETE", "/api/note/missing.md", None);
    assert_eq!(status, 404, "missing note delete: {missing}");
    let (status, _) = server.post("/api/trash/nope/restore", json!({}));
    assert_eq!(status, 404);
}

#[test]
fn purge_returns_entry_then_404_and_empty_reports_count() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "a.md", "# A\n");
    write_file(dir.path(), "b.md", "# B\n");
    write_file(dir.path(), "c.md", "# C\n");
    let server = TestServer::start(dir.path());

    let (status, a) = server.call("DELETE", "/api/note/a.md", None);
    assert_eq!(status, 200, "delete a: {a}");
    let a_id = a["entry"]["id"].as_str().unwrap().to_owned();
    let (status, purged) = server.call("DELETE", &format!("/api/trash/{a_id}"), None);
    assert_eq!(status, 200, "purge a: {purged}");
    assert_eq!(purged["id"], a_id);
    assert_eq!(purged["original_path"], "a.md");
    let (status, _) = server.call("DELETE", &format!("/api/trash/{a_id}"), None);
    assert_eq!(status, 404);
    let (status, _) = server.call("DELETE", "/api/trash/missing", None);
    assert_eq!(status, 404);

    let (status, _) = server.call("DELETE", "/api/note/b.md", None);
    assert_eq!(status, 200);
    let (status, _) = server.call("DELETE", "/api/note/c.md", None);
    assert_eq!(status, 200);
    let (status, empty) = server.post("/api/trash/empty", json!({}));
    assert_eq!(status, 200, "empty: {empty}");
    assert_eq!(empty["removed_count"], 2);
    assert_eq!(server.json("/api/trash").as_array().unwrap().len(), 0);
    let (status, empty_again) = server.post("/api/trash/empty", json!({}));
    assert_eq!(status, 200, "empty again: {empty_again}");
    assert_eq!(empty_again["removed_count"], 0);
}
