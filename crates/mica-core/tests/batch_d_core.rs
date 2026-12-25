//! Core coverage for Batch D1: favorites, duplicates, inbox archive, folder icons, activity, health repair.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;
use std::path::Path;
use std::process::Command;
use std::time::{Duration, UNIX_EPOCH};

use mica_core::{
    ActivityEvent, InboxCaptureRequest, MicaError, NoteFilter, NoteId, TemplateLocale, VaultConfig,
    VaultIndex, VaultStore, activity_events, archive_inbox_note, audit_vault,
    capture_inbox_note_at, duplicate_note, list_archived_inbox_groups, list_folder_icons,
    list_folders_with_icons, list_inbox_groups, list_notes, list_trash, move_folder, repair_issue,
    repair_issue_with_hash, set_favorite, set_folder_icon, trash_folder, unarchive_inbox_note,
};
use tempfile::TempDir;

fn write_file(root: &Path, rel: &str, content: &str) {
    let path = root.join(rel);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(&path, content).unwrap();
}

fn open_vault(root: &Path) -> (VaultConfig, VaultStore, VaultIndex) {
    let config = VaultConfig {
        timezone: "UTC".to_owned(),
        ..VaultConfig::default()
    };
    let store = VaultStore::new(root, &config).unwrap();
    let (index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    (config, store, index)
}

#[test]
fn favorite_round_trips_preserves_format_and_filters_notes() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "note.md",
        "---\n# keep me\ntitle: Note\n# another comment\n---\n\nBody\n",
    );
    let (config, store, mut index) = open_vault(dir.path());
    let id = NoteId::new("note.md").unwrap();

    let summary = set_favorite(&store, &mut index, &config, &id, true).unwrap();
    assert!(summary.favorite);
    let content = fs::read_to_string(dir.path().join("note.md")).unwrap();
    assert!(content.contains("favorite: true"), "{content}");
    assert!(content.contains("# keep me"), "{content}");
    assert!(content.contains("# another comment"), "{content}");

    let filter = NoteFilter {
        favorite: Some(true),
        ..NoteFilter::default()
    };
    let favorites = list_notes(&index, &filter).unwrap();
    assert_eq!(favorites.len(), 1);
    assert_eq!(favorites[0].id, id);
    assert!(favorites[0].favorite);

    let cleared = set_favorite(&store, &mut index, &config, &id, false).unwrap();
    assert!(!cleared.favorite);
    let content = fs::read_to_string(dir.path().join("note.md")).unwrap();
    assert!(!content.contains("favorite"), "{content}");
    assert!(content.contains("# keep me"), "{content}");
    let favorites = list_notes(&index, &filter).unwrap();
    assert!(favorites.is_empty());

    // TOML frontmatter also preserves format.
    write_file(
        dir.path(),
        "toml.md",
        "+++\ntitle = \"Toml\"\n+++\n\nBody\n",
    );
    let (_, store, mut index) = open_vault(dir.path());
    let toml_id = NoteId::new("toml.md").unwrap();
    set_favorite(&store, &mut index, &config, &toml_id, true).unwrap();
    let raw = fs::read_to_string(dir.path().join("toml.md")).unwrap();
    assert!(raw.starts_with("+++"), "{raw}");
    assert!(raw.contains("favorite = true"), "{raw}");
}

#[test]
fn duplicate_note_copies_fields_clears_aliases_and_handles_collisions() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "notes/plan.md",
        concat!(
            "---\n",
            "title: Plan\n",
            "tags: [work]\n",
            "aliases: [old-alias]\n",
            "cover: Assets/banner.png\n",
            "icon: 📋\n",
            "favorite: true\n",
            "created: 2020-01-01T00:00:00Z\n",
            "updated: 2020-01-02T00:00:00Z\n",
            "---\n\n",
            "# Plan\n\nBody stays unchanged.\n",
        ),
    );
    let (config, store, mut index) = open_vault(dir.path());
    let id = NoteId::new("notes/plan.md").unwrap();

    let first = duplicate_note(&store, &mut index, &config, &id, Some(TemplateLocale::En)).unwrap();
    assert_eq!(first.id.as_str(), "notes/plan-copy.md");
    assert_eq!(first.title, "Plan copy");
    assert_eq!(first.aliases, Vec::<String>::new());
    assert_eq!(first.tags, vec!["work"]);
    assert_eq!(first.icon.as_deref(), Some("📋"));
    assert_eq!(first.cover.as_deref(), Some("Assets/banner.png"));
    assert!(first.favorite);
    assert_ne!(first.created.as_deref(), Some("2020-01-01T00:00:00Z"));
    assert_ne!(first.updated.as_deref(), Some("2020-01-02T00:00:00Z"));
    let copy = fs::read_to_string(dir.path().join("notes/plan-copy.md")).unwrap();
    assert!(copy.contains("Body stays unchanged."), "{copy}");
    assert!(!copy.contains("old-alias"), "{copy}");
    assert!(copy.contains("favorite: true"), "{copy}");

    let second =
        duplicate_note(&store, &mut index, &config, &id, Some(TemplateLocale::En)).unwrap();
    assert_eq!(second.id.as_str(), "notes/plan-copy-2.md");
    let zh = duplicate_note(&store, &mut index, &config, &id, Some(TemplateLocale::Zh)).unwrap();
    assert_eq!(zh.id.as_str(), "notes/plan-copy-3.md");
    assert_eq!(zh.title, "Plan 副本");
}

#[test]
fn inbox_archive_round_trip_excludes_archive_from_default_list_and_rewrites_links() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "ref.md", "# Ref\n\n[[2026-01-01-1200]]\n");
    let (config, store, mut index) = open_vault(dir.path());
    let when = UNIX_EPOCH + Duration::from_secs(1_767_268_800);
    let item = capture_inbox_note_at(
        &store,
        &mut index,
        &config,
        &InboxCaptureRequest {
            text: "Archived thought".to_owned(),
            title: None,
            tags: vec![],
        },
        when,
    )
    .unwrap();
    let stem = item.id.clone();
    assert!(item.path.as_str().starts_with("Inbox/"));

    let report = archive_inbox_note(&store, &mut index, &stem).unwrap();
    assert_eq!(report.to, format!("Inbox/archive/{stem}.md"));
    assert!(
        dir.path()
            .join(format!("Inbox/archive/{stem}.md"))
            .is_file()
    );
    assert!(!dir.path().join(format!("Inbox/{stem}.md")).exists());
    assert!(list_trash(&store).unwrap().is_empty());
    assert!(list_inbox_groups(&index).is_empty());
    let archived = list_archived_inbox_groups(&index);
    assert_eq!(archived.len(), 1);
    assert_eq!(archived[0].items[0].id, stem);
    let audit = audit_vault(&index, &store).unwrap();
    assert!(audit.broken_links.is_empty(), "{:?}", audit.broken_links);

    let back = unarchive_inbox_note(&store, &mut index, &stem).unwrap();
    assert_eq!(back.to, format!("Inbox/{stem}.md"));
    assert!(dir.path().join(format!("Inbox/{stem}.md")).is_file());
    assert!(!dir.path().join(format!("Inbox/archive/{stem}.md")).exists());
    assert_eq!(list_inbox_groups(&index).len(), 1);
    assert!(list_archived_inbox_groups(&index).is_empty());
}

#[test]
fn folder_icons_set_clear_list_and_follow_move_and_trash() {
    let dir = TempDir::new().unwrap();
    fs::create_dir_all(dir.path().join("projects/sub")).unwrap();
    fs::create_dir_all(dir.path().join("empty")).unwrap();
    let (_, store, mut index) = open_vault(dir.path());

    let entry = set_folder_icon(&store, "projects", Some("🚀")).unwrap();
    assert_eq!(entry.path, "projects");
    assert_eq!(entry.icon.as_deref(), Some("🚀"));
    set_folder_icon(&store, "projects/sub", Some("📁")).unwrap();
    let icons = list_folder_icons(&store).unwrap();
    assert_eq!(icons.get("projects").map(String::as_str), Some("🚀"));
    assert_eq!(icons.get("projects/sub").map(String::as_str), Some("📁"));

    let listed = list_folders_with_icons(&store).unwrap();
    let project = listed.iter().find(|item| item.path == "projects").unwrap();
    assert_eq!(project.icon.as_deref(), Some("🚀"));

    move_folder(&store, &mut index, "projects", "renamed").unwrap();
    let icons = list_folder_icons(&store).unwrap();
    assert!(!icons.contains_key("projects"));
    assert!(!icons.contains_key("projects/sub"));
    assert_eq!(icons.get("renamed").map(String::as_str), Some("🚀"));
    assert_eq!(icons.get("renamed/sub").map(String::as_str), Some("📁"));

    trash_folder(&store, &mut index, "renamed").unwrap();
    assert!(list_folder_icons(&store).unwrap().is_empty());

    set_folder_icon(&store, "empty", Some("⭐")).unwrap();
    let cleared = set_folder_icon(&store, "empty", None).unwrap();
    assert!(cleared.icon.is_none());
    assert!(list_folder_icons(&store).unwrap().is_empty());

    let missing = set_folder_icon(&store, "missing", Some("⭐")).unwrap_err();
    assert!(matches!(missing, MicaError::FolderNotFound(_)));
}

#[test]
fn activity_uses_git_history_when_enabled_and_file_timestamps_otherwise() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "a.md",
        "---\ntitle: A\ncreated: 2024-01-01T00:00:00Z\nupdated: 2024-01-02T00:00:00Z\n---\n\n# A\n",
    );
    write_file(
        dir.path(),
        "b.md",
        "---\ntitle: B\ncreated: 2024-01-03T00:00:00Z\nupdated: 2024-01-03T00:00:00Z\n---\n\n# B\n",
    );
    let (config, store, index) = open_vault(dir.path());
    let events = activity_events(&store, &index, 10).unwrap();
    assert!(
        events
            .iter()
            .any(|event| event.note_id.as_str() == "a.md" && event.kind == "updated")
    );
    assert!(
        events
            .iter()
            .any(|event| event.note_id.as_str() == "a.md" && event.kind == "created")
    );
    assert!(
        events
            .iter()
            .any(|event| event.note_id.as_str() == "b.md" && event.kind == "created")
    );
    assert!(
        events
            .windows(2)
            .all(|pair| pair[0].timestamp >= pair[1].timestamp)
    );
    let json = serde_json::to_value(&events[0]).unwrap();
    assert!(json.get("author").is_none() && json.get("agent").is_none());
    assert_eq!(activity_events(&store, &index, 1).unwrap().len(), 1);

    // Enable git history and commit an edit; git events drive activity.
    let _ = config;
    let output = Command::new("git")
        .current_dir(dir.path())
        .args(["init", "-q"])
        .output()
        .unwrap();
    assert!(output.status.success());
    let git = |args: &[&str]| {
        let output = Command::new("git")
            .current_dir(dir.path())
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    };
    git(&["config", "user.email", "test@example.com"]);
    git(&["config", "user.name", "Test"]);
    git(&["add", "."]);
    git(&["commit", "-q", "-m", "initial"]);
    write_file(
        dir.path(),
        "a.md",
        "---\ntitle: A\ncreated: 2024-01-01T00:00:00Z\nupdated: 2024-02-02T00:00:00Z\n---\n\n# A\n\nEdited.\n",
    );
    git(&["add", "."]);
    git(&["commit", "-q", "-m", "edit a"]);
    let (_, store, index) = open_vault(dir.path());
    let events: Vec<ActivityEvent> = activity_events(&store, &index, 20).unwrap();
    assert!(
        events
            .iter()
            .any(|event| event.note_id.as_str() == "a.md" && event.kind == "updated")
    );
    assert!(
        events
            .iter()
            .any(|event| event.note_id.as_str() == "b.md" && event.kind == "created")
    );
}

#[test]
fn audit_repair_handles_broken_missing_ambiguous_and_revalidates() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "source.md",
        "# Source\n\n[[missing|Alias]]\n[[new-target]]\n![pic](Assets/gone.png)\n[[dup]]\n",
    );
    write_file(
        dir.path(),
        "cover.md",
        "---\ncover: Assets/missing-cover.png\n---\n\nBody\n",
    );
    write_file(dir.path(), "x/dup.md", "# Dup X\n");
    write_file(dir.path(), "y/dup.md", "# Dup Y\n");
    let (config, store, mut index) = open_vault(dir.path());
    let report = audit_vault(&index, &store).unwrap();
    let broken_missing = report
        .broken_links
        .iter()
        .find(|item| item.raw_target == "missing")
        .unwrap()
        .clone();
    let broken_new = report
        .broken_links
        .iter()
        .find(|item| item.raw_target == "new-target")
        .unwrap()
        .clone();
    let ambiguous = report.ambiguous_links[0].clone();
    assert!(!broken_missing.id.is_empty());
    assert!(!ambiguous.id.is_empty());

    repair_issue(
        &store,
        &mut index,
        &config,
        &broken_missing.id,
        "remove-link",
    )
    .unwrap();
    let content = fs::read_to_string(dir.path().join("source.md")).unwrap();
    assert!(content.contains("Alias"), "{content}");
    assert!(!content.contains("[[missing"), "{content}");

    repair_issue(&store, &mut index, &config, &broken_new.id, "create-note").unwrap();
    assert!(dir.path().join("new-target.md").is_file());

    repair_issue(&store, &mut index, &config, &ambiguous.id, "full-path").unwrap();
    let content = fs::read_to_string(dir.path().join("source.md")).unwrap();
    assert!(content.contains("/x/dup.md"), "{content}");
    let after = audit_vault(&index, &store).unwrap();
    assert!(after.broken_links.is_empty(), "{:?}", after.broken_links);
    assert!(
        after.ambiguous_links.is_empty(),
        "{:?}",
        after.ambiguous_links
    );

    let missing = after
        .missing_assets
        .iter()
        .find(|item| item.target == "Assets/gone.png")
        .unwrap()
        .clone();
    repair_issue(&store, &mut index, &config, &missing.id, "remove-reference").unwrap();
    let content = fs::read_to_string(dir.path().join("source.md")).unwrap();
    assert!(!content.contains("Assets/gone.png"), "{content}");
    assert!(content.contains("pic"), "{content}");

    let after = audit_vault(&index, &store).unwrap();
    let cover_missing = after
        .missing_assets
        .iter()
        .find(|item| item.target == "Assets/missing-cover.png")
        .unwrap()
        .clone();
    repair_issue(
        &store,
        &mut index,
        &config,
        &cover_missing.id,
        "remove-reference",
    )
    .unwrap();
    let cover_content = fs::read_to_string(dir.path().join("cover.md")).unwrap();
    assert!(!cover_content.contains("missing-cover"), "{cover_content}");
    assert!(
        audit_vault(&index, &store)
            .unwrap()
            .missing_assets
            .is_empty()
    );

    // Repair revalidates: the same issue id is now stale.
    let stale =
        repair_issue(&store, &mut index, &config, &missing.id, "remove-reference").unwrap_err();
    assert!(matches!(stale, MicaError::InvalidOperation(_)));

    // CAS conflict is surfaced when expected hash is stale.
    write_file(dir.path(), "cas.md", "# CAS\n\n[[ghost]]\n");
    let (_, store, mut index) = open_vault(dir.path());
    let cas_report = audit_vault(&index, &store).unwrap();
    let ghost = cas_report
        .broken_links
        .iter()
        .find(|item| item.raw_target == "ghost")
        .unwrap()
        .clone();
    let conflict = repair_issue_with_hash(
        &store,
        &mut index,
        &config,
        &ghost.id,
        "remove-link",
        Some("deadbeef"),
    )
    .unwrap_err();
    assert!(matches!(conflict, MicaError::ContentHashMismatch { .. }));
}

#[test]
fn orphan_dismissal_filters_audit_and_expires_when_file_changes() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "lonely.md", "# Lonely\n\nNo links.\n");
    write_file(dir.path(), "a.md", "# A\n\n[[B]]\n");
    write_file(dir.path(), "b.md", "# B\n");
    let (config, store, mut index) = open_vault(dir.path());
    let report = audit_vault(&index, &store).unwrap();
    assert!(
        report
            .orphan_notes
            .contains(&NoteId::new("lonely.md").unwrap())
    );
    let issue = report
        .orphan_issues
        .iter()
        .find(|item| item.note_id.as_str() == "lonely.md")
        .unwrap()
        .clone();
    assert!(report.orphan_notes.iter().all(|id| id.as_str() != "b.md"));

    repair_issue(&store, &mut index, &config, &issue.id, "dismiss").unwrap();
    let filtered = audit_vault(&index, &store).unwrap();
    assert!(
        filtered
            .orphan_notes
            .iter()
            .all(|id| id.as_str() != "lonely.md")
    );
    assert!(
        filtered
            .orphan_issues
            .iter()
            .all(|item| item.note_id.as_str() != "lonely.md")
    );

    // Changing the note invalidates the dismissal.
    write_file(dir.path(), "lonely.md", "# Lonely\n\nChanged content.\n");
    let (_, store, mut index) = open_vault(dir.path());
    let after_change = audit_vault(&index, &store).unwrap();
    assert!(
        after_change
            .orphan_notes
            .contains(&NoteId::new("lonely.md").unwrap())
    );
    assert!(
        after_change
            .orphan_issues
            .iter()
            .any(|item| item.id == issue.id)
    );
    // The stale dismissal no longer counts as a valid repair target? It is present again and can be dismissed again.
    repair_issue(&store, &mut index, &config, &issue.id, "dismiss").unwrap();
    assert!(
        audit_vault(&index, &store)
            .unwrap()
            .orphan_notes
            .iter()
            .all(|id| id.as_str() != "lonely.md")
    );
}
