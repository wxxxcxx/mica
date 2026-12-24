//! HTTP integration tests for folder, move and folder-rename endpoints.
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
fn folder_create_list_and_validation_errors() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "seed.md", "# Seed\n");
    fs::create_dir_all(dir.path().join("empty")).unwrap();
    let server = TestServer::start(dir.path());

    let (status, created) = server.post("/api/folders", json!({"path": "/notes/daily/"}));
    assert_eq!(status, 201, "created: {created}");
    assert_eq!(created["path"], "notes/daily");
    assert!(dir.path().join("notes/daily").is_dir());

    let (status, nested) = server.post("/api/folders", json!({"path": "notes/daily/sub"}));
    assert_eq!(status, 201, "nested: {nested}");
    assert_eq!(nested["path"], "notes/daily/sub");

    let (status, conflict) = server.post("/api/folders", json!({"path": "notes/daily"}));
    assert_eq!(status, 409, "conflict: {conflict}");

    let (status, traversal) = server.post("/api/folders", json!({"path": "../escape"}));
    assert_eq!(status, 400, "traversal: {traversal}");
    let (status, hidden) = server.post("/api/folders", json!({"path": ".hidden/x"}));
    assert_eq!(status, 400, "hidden: {hidden}");
    let (status, extra) = server.post("/api/folders", json!({"path": "ok", "extra": true}));
    assert_eq!(status, 400, "unknown field: {extra}");
    assert!(!dir.path().join("../escape").exists());
    assert!(!dir.path().join(".hidden").exists());

    let folders = server.json("/api/folders");
    assert_eq!(
        folders,
        json!(["empty", "notes", "notes/daily", "notes/daily/sub"])
    );
    let audit = server.json("/api/audit");
    assert_eq!(audit["summary"]["broken_link_count"], 0);
}

#[test]
fn move_note_into_folder_and_rename_folder_with_link_rewrites() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "inbox/todo.md", "# Todo\n");
    write_file(
        dir.path(),
        "index.md",
        "# Index\n\n[todo](inbox/todo.md) and [[projects/alpha]]\n",
    );
    write_file(dir.path(), "projects/alpha.md", "# Alpha\n");
    fs::create_dir_all(dir.path().join("archive")).unwrap();
    let server = TestServer::start(dir.path());
    let index_before = read(dir.path(), "index.md");

    let (status, plan) = server.post(
        "/api/move",
        json!({"from": "inbox/todo.md", "to": "archive", "dry_run": true}),
    );
    assert_eq!(status, 200, "plan: {plan}");
    assert_eq!(plan["from"], "inbox/todo.md");
    assert_eq!(plan["to"], "archive/todo.md");
    assert_eq!(plan["is_folder"], false);
    assert_eq!(plan["moved_notes"].as_array().unwrap().len(), 1);
    assert_eq!(plan["link_edits"].as_array().unwrap().len(), 1);
    assert_eq!(plan["ambiguous_blockers"], json!([]));
    assert!(dir.path().join("inbox/todo.md").is_file());
    assert!(!dir.path().join("archive/todo.md").exists());
    assert_eq!(read(dir.path(), "index.md"), index_before);

    let (status, report) = server.post(
        "/api/move",
        json!({"from": "inbox/todo.md", "to": "archive"}),
    );
    assert_eq!(status, 200, "report: {report}");
    assert_eq!(report["to"], "archive/todo.md");
    assert_eq!(report["rewritten_links"], 1);
    assert_eq!(report["updated_notes"], json!(["index.md"]));
    assert!(dir.path().join("archive/todo.md").is_file());
    assert!(!dir.path().join("inbox/todo.md").exists());
    let index_after = read(dir.path(), "index.md");
    assert!(
        index_after.contains("[todo](archive/todo.md)"),
        "{index_after}"
    );

    let (status, folder_plan) = server.post(
        "/api/move",
        json!({"from": "projects", "to": "docs/projects", "dry_run": true}),
    );
    assert_eq!(status, 200, "folder plan: {folder_plan}");
    assert_eq!(folder_plan["is_folder"], true);
    assert_eq!(folder_plan["moved_notes"][0]["from"], "projects/alpha.md");
    assert_eq!(
        folder_plan["moved_notes"][0]["to"],
        "docs/projects/alpha.md"
    );
    assert!(dir.path().join("projects/alpha.md").is_file());

    let (status, folder_report) = server.post(
        "/api/move",
        json!({"from": "projects", "to": "docs/projects"}),
    );
    assert_eq!(status, 200, "folder report: {folder_report}");
    assert_eq!(folder_report["is_folder"], true);
    assert_eq!(folder_report["rewritten_links"], 1);
    assert!(dir.path().join("docs/projects/alpha.md").is_file());
    assert!(!dir.path().join("projects").exists());
    let index_after = read(dir.path(), "index.md");
    assert!(
        index_after.contains("[[docs/projects/alpha]]"),
        "{index_after}"
    );

    let folders = server.json("/api/folders");
    assert!(
        folders
            .as_array()
            .unwrap()
            .iter()
            .any(|folder| folder == "docs/projects")
    );
    let audit = server.json("/api/audit");
    assert_eq!(audit["summary"]["broken_link_count"], 0);
    assert_eq!(audit["summary"]["ambiguous_link_count"], 0);
}

#[test]
fn move_reports_conflicts_ambiguous_links_and_invalid_targets() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "a/dup.md", "# Dup A\n");
    write_file(dir.path(), "b/dup.md", "# Dup B\n");
    write_file(dir.path(), "source.md", "# Source\n\n[[dup]]\n");
    let server = TestServer::start(dir.path());
    let source_before = read(dir.path(), "source.md");

    let (status, plan) = server.post(
        "/api/move",
        json!({"from": "a", "to": "moved", "dry_run": true}),
    );
    assert_eq!(status, 200, "ambiguous plan: {plan}");
    assert_eq!(plan["ambiguous_blockers"].as_array().unwrap().len(), 1);

    let (status, blocked) = server.post("/api/move", json!({"from": "a", "to": "moved"}));
    assert_eq!(status, 409, "ambiguous: {blocked}");
    assert!(dir.path().join("a/dup.md").is_file());
    assert!(!dir.path().join("moved").exists());
    assert_eq!(read(dir.path(), "source.md"), source_before);

    let (status, existing) = server.post("/api/move", json!({"from": "a", "to": "b"}));
    assert_eq!(status, 409, "existing target: {existing}");
    let (status, nested) = server.post("/api/move", json!({"from": "a", "to": "a/sub"}));
    assert_eq!(status, 400, "self nesting: {nested}");
    let (status, missing) = server.post("/api/move", json!({"from": "missing", "to": "dest"}));
    assert_eq!(status, 400, "non-folder non-md: {missing}");
    let (status, missing_note) =
        server.post("/api/move", json!({"from": "missing.md", "to": "dest.md"}));
    assert_eq!(status, 404, "missing note: {missing_note}");
    let (status, extra) = server.post(
        "/api/move",
        json!({"from": "a/dup.md", "to": "x.md", "extra": 1}),
    );
    assert_eq!(status, 400, "unknown field: {extra}");
    assert!(dir.path().join("a").is_dir());
}

#[test]
fn rename_accepts_folders_and_keeps_note_renames_compatible() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "projects/alpha.md", "# Alpha\n");
    write_file(
        dir.path(),
        "outside.md",
        "# Outside\n\nSee [[projects/alpha]] and [alpha](projects/alpha.md)\n",
    );
    let server = TestServer::start(dir.path());
    let outside_before = read(dir.path(), "outside.md");

    let (status, plan) = server.post(
        "/api/rename",
        json!({"from": "projects", "to": "renamed", "dry_run": true}),
    );
    assert_eq!(status, 200, "folder plan: {plan}");
    assert_eq!(plan["from"], "projects");
    assert_eq!(plan["to"], "renamed");
    assert_eq!(plan["is_folder"], true);
    assert_eq!(plan["link_edits"].as_array().unwrap().len(), 2);
    assert!(dir.path().join("projects/alpha.md").is_file());
    assert_eq!(read(dir.path(), "outside.md"), outside_before);

    let (status, report) = server.post("/api/rename", json!({"from": "projects", "to": "renamed"}));
    assert_eq!(status, 200, "folder report: {report}");
    assert_eq!(report["is_folder"], true);
    assert_eq!(report["rewritten_links"], 2);
    assert_eq!(report["moved_notes"][0]["to"], "renamed/alpha.md");
    assert!(dir.path().join("renamed/alpha.md").is_file());
    assert!(!dir.path().join("projects").exists());
    let outside = read(dir.path(), "outside.md");
    assert!(outside.contains("[[renamed/alpha]]"), "{outside}");
    assert!(outside.contains("[alpha](renamed/alpha.md)"), "{outside}");

    let (status, plan) = server.post(
        "/api/rename",
        json!({"from": "outside.md", "to": "home.md", "dry_run": true}),
    );
    assert_eq!(status, 200, "note plan: {plan}");
    assert_eq!(plan["from"], "outside.md");
    assert_eq!(plan["to"], "home.md");
    assert!(plan.get("is_folder").is_none(), "plan: {plan}");

    let (status, report) = server.post(
        "/api/rename",
        json!({"from": "outside.md", "to": "home.md"}),
    );
    assert_eq!(status, 200, "note report: {report}");
    assert_eq!(report["from"], "outside.md");
    assert_eq!(report["to"], "home.md");
    assert!(dir.path().join("home.md").is_file());
    assert!(!dir.path().join("outside.md").exists());

    let (status, bad) = server.post("/api/rename", json!({"from": "missing", "to": "x"}));
    assert_eq!(status, 400, "non-folder non-md from: {bad}");
    let (status, bad_ext) =
        server.post("/api/rename", json!({"from": "home.md", "to": "home.txt"}));
    assert_eq!(status, 400, "non-md target: {bad_ext}");
}
