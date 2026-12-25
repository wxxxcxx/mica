//! Local CLI coverage for interface-alignment batch B commands.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod common;

use std::fs;

use common::{dir_str, run, stdout, write_file};
use serde_json::{Value, json};
use tempfile::TempDir;

fn parse_json(output: &std::process::Output) -> Value {
    serde_json::from_str(&stdout(output)).unwrap()
}

#[test]
fn config_get_and_set_include_new_switches() {
    let dir = TempDir::new().unwrap();
    let root = dir_str(&dir);
    let initial = parse_json(&run(&["config", "get", root, "--json"]));
    assert_eq!(initial["search"]["aliases"]["value"], true);
    assert_eq!(initial["search"]["tags"]["value"], true);
    assert_eq!(initial["attachments"]["paste_image"]["value"], true);

    let updated = parse_json(&run(&[
        "config",
        "set",
        "search.aliases=false",
        "search.tags=false",
        "attachments.paste_image=false",
        root,
        "--json",
    ]));
    assert_eq!(updated["search"]["aliases"]["value"], false);
    assert_eq!(updated["search"]["aliases"]["source"], "file");
    assert_eq!(updated["search"]["tags"]["value"], false);
    assert_eq!(updated["attachments"]["paste_image"]["value"], false);
    let raw = fs::read_to_string(dir.path().join(".mica/config.toml")).unwrap();
    assert!(raw.contains("aliases = false"), "{raw}");
    assert!(raw.contains("tags = false"), "{raw}");
    assert!(raw.contains("paste_image = false"), "{raw}");
}

#[test]
fn rename_title_folder_delete_and_trash_purge_commands() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "note.md", "---\ntitle: Old\n---\n\n# Old\n");
    write_file(dir.path(), "docs/a.md", "# A\n");
    let root = dir_str(&dir);

    let renamed = parse_json(&run(&[
        "rename", "note.md", "--title", "New", root, "--json",
    ]));
    assert_eq!(renamed["title"], "New");
    assert_eq!(renamed["id"], "note.md");
    assert!(dir.path().join("note.md").is_file());

    let deleted = parse_json(&run(&["folder", "delete", "docs", root, "--json"]));
    let trash_id = deleted["entry"]["id"].as_str().unwrap().to_owned();
    assert_eq!(deleted["entry"]["original_path"], "docs");
    assert_eq!(deleted["entry"]["kind"], "folder");
    assert!(!dir.path().join("docs").exists());

    let trash = parse_json(&run(&["trash", "list", root, "--json"]));
    assert_eq!(trash.as_array().unwrap().len(), 1);
    let purged = parse_json(&run(&["trash", "purge", &trash_id, root, "--json"]));
    assert_eq!(purged["id"], trash_id);
    let trash = parse_json(&run(&["trash", "list", root, "--json"]));
    assert!(trash.as_array().unwrap().is_empty());
}

#[test]
fn attachments_upload_delete_and_cleanup_commands() {
    let dir = TempDir::new().unwrap();
    let uploads = TempDir::new().unwrap();
    fs::write(uploads.path().join("one.png"), b"one").unwrap();
    fs::write(uploads.path().join("two.pdf"), b"two-pdf").unwrap();
    let root = dir_str(&dir);

    let uploaded = parse_json(&run(&[
        "attachments",
        "upload",
        uploads.path().join("one.png").to_str().unwrap(),
        uploads.path().join("two.pdf").to_str().unwrap(),
        root,
        "--json",
    ]));
    assert_eq!(uploaded["files"].as_array().unwrap().len(), 2);
    assert_eq!(uploaded["path"], "Assets/one.png");

    let listed = parse_json(&run(&["attachments", "list", root, "--json"]));
    let items = listed.as_array().unwrap();
    assert_eq!(items.len(), 2);
    let pdf = items
        .iter()
        .find(|item| item["path"] == "Assets/two.pdf")
        .unwrap();
    assert_eq!(pdf["kind"], "document");
    assert!(pdf["modified"].is_string());

    let deleted = parse_json(&run(&[
        "attachments",
        "delete",
        "Assets/one.png",
        root,
        "--json",
    ]));
    assert_eq!(deleted["deleted"], true);
    let cleanup = parse_json(&run(&[
        "attachments",
        "cleanup-orphans",
        "--confirm",
        root,
        "--json",
    ]));
    assert_eq!(cleanup["removed_count"], 1);
    assert_eq!(cleanup["removed"], json!(["Assets/two.pdf"]));
    assert!(!dir.path().join("Assets/two.pdf").exists());
}

#[test]
fn inbox_list_promote_mentions_tasks_and_tag_details() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "target.md",
        "---\ntitle: Target Note\ntags: [project]\nupdated: 2024-01-01T00:00:00Z\n---\n\n# Target Note\n",
    );
    write_file(
        dir.path(),
        "source.md",
        concat!(
            "---\ntitle: Source\ntags: [project/sub]\n",
            "updated: 2025-01-01T00:00:00Z\n---\n\n",
            "See Target Note here.\n\n- [ ] first task\n- [x] second task\n",
        ),
    );
    let root = dir_str(&dir);

    let captured = parse_json(&run(&["capture", "Quick thought", root, "--json"]));
    let inbox_id = captured["id"].as_str().unwrap().to_owned();
    let groups = parse_json(&run(&["inbox", "list", root, "--json"]));
    assert!(
        groups[0]["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["id"] == inbox_id)
    );
    let promoted = parse_json(&run(&[
        "inbox", "promote", &inbox_id, "--folder", "notes", "--title", "Promoted", root, "--json",
    ]));
    assert!(
        promoted["to"].as_str().unwrap().starts_with("notes/"),
        "{promoted}"
    );

    let mentions = parse_json(&run(&["mentions", "list", "target.md", root, "--json"]));
    let mention = &mentions[0];
    let span = format!(
        "{}:{}",
        mention["span"]["start"].as_u64().unwrap(),
        mention["span"]["end"].as_u64().unwrap()
    );
    let linked = parse_json(&run(&[
        "mentions",
        "link",
        "target.md",
        "--source",
        "source.md",
        "--span",
        &span,
        root,
        "--json",
    ]));
    assert_eq!(linked["source_id"], "source.md");
    assert_eq!(linked["target_id"], "target.md");
    let source = fs::read_to_string(dir.path().join("source.md")).unwrap();
    assert!(source.contains("[[target"), "{source}");

    let tasks = parse_json(&run(&["tasks", "list", root, "--json"]));
    let task_list = tasks.as_array().unwrap();
    assert!(
        task_list
            .iter()
            .any(|task| task["note_id"] == "source.md" && task["checked"] == false)
    );
    let toggled = parse_json(&run(&[
        "tasks",
        "toggle",
        "source.md",
        "0",
        "--checked",
        "true",
        root,
        "--json",
    ]));
    assert_eq!(toggled["checked"], true);

    let details = parse_json(&run(&["tags", root, "--details", "--json"]));
    let parent = details
        .as_array()
        .unwrap()
        .iter()
        .find(|tag| tag["tag"] == "project")
        .unwrap();
    assert_eq!(parent["family_total"], 2);
    assert!(parent["last_used"].is_string());
}

#[test]
fn template_new_edit_copy_and_history_commands() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "note.md", "# Note\n\nOriginal body.\n");
    let root = dir_str(&dir);

    let created = parse_json(&run(&[
        "template",
        "new",
        "meeting",
        "--content",
        "# {{title}}\n",
        "--description",
        "Team notes",
        root,
        "--json",
    ]));
    assert_eq!(created["name"], "meeting");
    assert_eq!(created["description"], "Team notes");
    assert_eq!(created["use_count"], 0);

    let edited = parse_json(&run(&[
        "template",
        "edit",
        "meeting",
        "--content",
        "# Edited {{title}}\n",
        "--description",
        "Updated notes",
        root,
        "--json",
    ]));
    assert_eq!(edited["description"], "Updated notes");
    assert!(edited["content"].as_str().unwrap().contains("Edited"));

    let copied = parse_json(&run(&[
        "template",
        "copy",
        "meeting",
        "meeting-2",
        root,
        "--json",
    ]));
    assert_eq!(copied["name"], "meeting-2");
    assert_eq!(copied["description"], "Updated notes");

    let new_note = parse_json(&run(&[
        "new",
        "Weekly",
        root,
        "--template",
        "meeting",
        "--json",
    ]));
    assert_eq!(new_note["title"], "Weekly");
    let list = parse_json(&run(&["template", "list", root, "--json"]));
    let meeting = list
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["name"] == "meeting")
        .unwrap();
    assert_eq!(meeting["use_count"], 1);

    let status = parse_json(&run(&["history", "status", root, "--json"]));
    assert_eq!(status["enabled"], false);
    let initialized = parse_json(&run(&["history", "init", root, "--json"]));
    assert_eq!(initialized["enabled"], true);
    let commits = parse_json(&run(&["history", "list", "note.md", root, "--json"]));
    let rev = commits[0]["rev"].as_str().unwrap().to_owned();
    let shown = parse_json(&run(&["history", "show", "note.md", &rev, root, "--json"]));
    assert!(
        shown["content"]
            .as_str()
            .unwrap()
            .contains("Original body.")
    );
    fs::write(dir.path().join("note.md"), "# Note\n\nChanged body.\n").unwrap();
    let restored = parse_json(&run(&[
        "history",
        "restore",
        "note.md",
        &rev,
        "--confirm",
        root,
        "--json",
    ]));
    assert_eq!(restored["rev"], rev);
    let content = fs::read_to_string(dir.path().join("note.md")).unwrap();
    assert!(content.contains("Original body."), "{content}");
    assert!(!content.contains("Changed body."), "{content}");
}
