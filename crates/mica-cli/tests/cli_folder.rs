//! End-to-end CLI tests for `mica folder` and `mica mv`.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod common;

use std::fs;
use std::path::Path;

use common::{dir_str, run, stderr, stdout, write_file};
use serde_json::Value;
use tempfile::TempDir;

fn read(root: &Path, rel: &str) -> String {
    fs::read_to_string(root.join(rel)).unwrap()
}

#[test]
fn folder_create_and_list_human_and_json() {
    let dir = TempDir::new().unwrap();
    fs::create_dir_all(dir.path().join("empty")).unwrap();

    let out = run(&["folder", "create", "notes/daily", dir_str(&dir)]);
    assert!(
        stdout(&out).contains("created folder notes/daily"),
        "{}",
        stdout(&out)
    );
    assert!(dir.path().join("notes/daily").is_dir());

    let json = run(&["folder", "create", "notes/weekly", dir_str(&dir), "--json"]);
    let created: Value = serde_json::from_str(&stdout(&json)).unwrap();
    assert_eq!(created["path"], "notes/weekly");

    let failed = common::mica(&["folder", "create", "notes/daily", dir_str(&dir)]);
    assert!(!failed.status.success());
    assert!(
        stderr(&failed).contains("already exists"),
        "{}",
        stderr(&failed)
    );

    let unsafe_dir = common::mica(&["folder", "create", "../escape", dir_str(&dir)]);
    assert!(!unsafe_dir.status.success());
    assert!(!dir.path().join("../escape").exists());

    let listed = run(&["folder", "list", dir_str(&dir)]);
    let listed_text = stdout(&listed);
    let lines: Vec<&str> = listed_text.lines().collect();
    assert_eq!(
        lines,
        vec!["empty", "notes", "notes/daily", "notes/weekly"],
        "{listed_text}"
    );

    let listed_json = run(&["folder", "list", dir_str(&dir), "--json"]);
    let folders: Vec<String> = serde_json::from_str(&stdout(&listed_json)).unwrap();
    assert_eq!(
        folders,
        vec!["empty", "notes", "notes/daily", "notes/weekly"]
    );
}

#[test]
fn mv_moves_note_and_folder_with_dry_run_and_json() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "Inbox/todo.md", "# Todo\n");
    write_file(
        dir.path(),
        "index.md",
        "# Index\n\n[todo](Inbox/todo.md) and [[projects/alpha]]\n",
    );
    write_file(dir.path(), "projects/alpha.md", "# Alpha\n");
    fs::create_dir_all(dir.path().join("archive")).unwrap();
    let index_before = read(dir.path(), "index.md");

    let plan_out = run(&["mv", "Inbox/todo.md", "archive", dir_str(&dir), "--dry-run"]);
    let text = stdout(&plan_out);
    assert!(
        text.contains("plan: note Inbox/todo.md -> archive/todo.md"),
        "{text}"
    );
    assert!(text.contains("1 link edits"), "{text}");
    assert!(dir.path().join("Inbox/todo.md").is_file());
    assert!(!dir.path().join("archive/todo.md").exists());
    assert_eq!(read(dir.path(), "index.md"), index_before);

    let report_out = run(&["mv", "Inbox/todo.md", "archive", dir_str(&dir), "--json"]);
    let report: Value = serde_json::from_str(&stdout(&report_out)).unwrap();
    assert_eq!(report["from"], "Inbox/todo.md");
    assert_eq!(report["to"], "archive/todo.md");
    assert_eq!(report["is_folder"], false);
    assert_eq!(report["moved_notes"].as_array().unwrap().len(), 1);
    assert_eq!(report["rewritten_links"], 1);
    assert_eq!(report["updated_notes"], serde_json::json!(["index.md"]));
    assert!(dir.path().join("archive/todo.md").is_file());
    assert!(!dir.path().join("Inbox/todo.md").exists());
    let index_after = read(dir.path(), "index.md");
    assert!(
        index_after.contains("[todo](archive/todo.md)"),
        "{index_after}"
    );

    let folder_plan = run(&[
        "mv",
        "projects",
        "docs/projects",
        dir_str(&dir),
        "--dry-run",
        "--json",
    ]);
    let plan: Value = serde_json::from_str(&stdout(&folder_plan)).unwrap();
    assert_eq!(plan["is_folder"], true);
    assert_eq!(plan["moved_notes"][0]["to"], "docs/projects/alpha.md");
    assert!(dir.path().join("projects/alpha.md").is_file());

    let folder_out = run(&["mv", "projects", "docs/projects", dir_str(&dir)]);
    let text = stdout(&folder_out);
    assert!(
        text.contains("moved folder projects -> docs/projects"),
        "{text}"
    );
    assert!(dir.path().join("docs/projects/alpha.md").is_file());
    assert!(!dir.path().join("projects").exists());
    let index_after = read(dir.path(), "index.md");
    assert!(
        index_after.contains("[[docs/projects/alpha]]"),
        "{index_after}"
    );

    let folders = run(&["folder", "list", dir_str(&dir), "--json"]);
    let folders: Vec<String> = serde_json::from_str(&stdout(&folders)).unwrap();
    assert!(folders.contains(&"docs/projects".to_owned()), "{folders:?}");
}

#[test]
fn mv_refuses_ambiguous_folder_move_without_disk_changes() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "a/dup.md", "# Dup A\n");
    write_file(dir.path(), "b/dup.md", "# Dup B\n");
    write_file(dir.path(), "source.md", "# Source\n\n[[dup]]\n");
    let source_before = read(dir.path(), "source.md");

    let out = common::mica(&["mv", "a", "moved", dir_str(&dir)]);
    assert!(!out.status.success());
    assert!(stderr(&out).contains("ambiguous"), "{}", stderr(&out));
    assert!(dir.path().join("a/dup.md").is_file());
    assert!(!dir.path().join("moved").exists());
    assert_eq!(read(dir.path(), "source.md"), source_before);

    let missing = common::mica(&["mv", "missing.md", "dest.md", dir_str(&dir)]);
    assert!(!missing.status.success());
    assert!(
        stderr(&missing).contains("note not found"),
        "{}",
        stderr(&missing)
    );

    let invalid = common::mica(&["mv", "missing-dir", "dest", dir_str(&dir)]);
    assert!(!invalid.status.success());
    assert!(
        stderr(&invalid).contains("note id must end with .md"),
        "{}",
        stderr(&invalid)
    );
}
