//! End-to-end CLI tests for `mica trash list|restore|empty`.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod common;

use std::fs;
use std::path::Path;

use common::{dir_str, mica, run, stderr, stdout, write_file};
use mica_core::{NoteId, TrashEntry, VaultConfig, VaultIndex, VaultStore, trash_note};
use serde_json::Value;
use tempfile::TempDir;

fn read(root: &Path, rel: &str) -> String {
    fs::read_to_string(root.join(rel)).unwrap()
}

fn seed_trash(root: &Path, rel: &str) -> TrashEntry {
    let config = VaultConfig::default();
    let store = VaultStore::new(root, &config).unwrap();
    let (mut index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    let id = NoteId::new(rel).unwrap();
    trash_note(&store, &mut index, &id).unwrap().entry
}

fn trash_entries(root: &Path) -> Vec<String> {
    let dir = root.join(".mica").join("trash");
    let Ok(read) = fs::read_dir(dir) else {
        return Vec::new();
    };
    read.map(|item| item.unwrap().file_name().to_string_lossy().into_owned())
        .collect()
}

#[test]
fn trash_list_supports_human_and_json_output() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "note.md",
        "---\ntitle: Trashed Note\n---\n\n# Trashed Note\n",
    );
    let entry = seed_trash(dir.path(), "note.md");

    let human = run(&["trash", "list", dir_str(&dir)]);
    let text = stdout(&human);
    assert!(text.contains(&entry.id), "{text}");
    assert!(text.contains("note.md"), "{text}");
    assert!(text.contains("Trashed Note"), "{text}");

    let json = run(&["trash", "list", dir_str(&dir), "--json"]);
    let entries: Value = serde_json::from_str(&stdout(&json)).unwrap();
    let first = &entries.as_array().unwrap()[0];
    assert_eq!(first["id"], entry.id);
    assert_eq!(first["original_path"], "note.md");
    assert_eq!(first["kind"], "note");
    assert_eq!(first["title"], "Trashed Note");
    assert!(first["deleted_at"].is_string());

    let empty = TempDir::new().unwrap();
    let empty_human = run(&["trash", "list", dir_str(&empty)]);
    assert!(stdout(&empty_human).contains("trash is empty"));
    let empty_json = run(&["trash", "list", dir_str(&empty), "--json"]);
    assert_eq!(stdout(&empty_json).trim(), "[]");
}

#[test]
fn trash_restore_reports_success_json_and_conflict_exit_code() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "note.md", "# Restore Me\n\nBody.\n");
    let entry = seed_trash(dir.path(), "note.md");

    let human = run(&["trash", "restore", &entry.id, dir_str(&dir)]);
    assert_eq!(stdout(&human).trim(), "restored note.md");
    assert_eq!(read(dir.path(), "note.md"), "# Restore Me\n\nBody.\n");
    assert!(trash_entries(dir.path()).is_empty());

    let second = seed_trash(dir.path(), "note.md");
    let json = run(&["trash", "restore", &second.id, dir_str(&dir), "--json"]);
    let report: Value = serde_json::from_str(&stdout(&json)).unwrap();
    assert_eq!(report["id"], second.id);
    assert_eq!(report["restored_path"], "note.md");
    assert_eq!(report["kind"], "note");

    let conflict = seed_trash(dir.path(), "note.md");
    write_file(dir.path(), "note.md", "# Blocking\n");
    let failed = mica(&["trash", "restore", &conflict.id, dir_str(&dir)]);
    assert_eq!(failed.status.code(), Some(1));
    assert!(
        stderr(&failed).contains("destination already exists"),
        "stderr: {}",
        stderr(&failed)
    );
    assert_eq!(read(dir.path(), "note.md"), "# Blocking\n");
    assert_eq!(trash_entries(dir.path()).len(), 1);

    let failed_json = mica(&["trash", "restore", &conflict.id, dir_str(&dir), "--json"]);
    assert_eq!(failed_json.status.code(), Some(1));
    assert!(
        stderr(&failed_json).contains("destination already exists"),
        "stderr: {}",
        stderr(&failed_json)
    );
}

#[test]
fn trash_empty_supports_human_and_json_output() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "a.md", "# A\n");
    write_file(dir.path(), "b.md", "# B\n");
    seed_trash(dir.path(), "a.md");
    seed_trash(dir.path(), "b.md");

    let human = run(&["trash", "empty", dir_str(&dir)]);
    assert_eq!(stdout(&human).trim(), "emptied 2 item(s)");
    assert!(trash_entries(dir.path()).is_empty());

    write_file(dir.path(), "c.md", "# C\n");
    seed_trash(dir.path(), "c.md");
    let json = run(&["trash", "empty", dir_str(&dir), "--json"]);
    let report: Value = serde_json::from_str(&stdout(&json)).unwrap();
    assert_eq!(report["removed_count"], 1);

    let again = run(&["trash", "empty", dir_str(&dir), "--json"]);
    let report: Value = serde_json::from_str(&stdout(&again)).unwrap();
    assert_eq!(report["removed_count"], 0);

    let empty = TempDir::new().unwrap();
    let human_empty = run(&["trash", "empty", dir_str(&empty)]);
    assert_eq!(stdout(&human_empty).trim(), "emptied 0 item(s)");
}
