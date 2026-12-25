//! Legacy vault-layout migration: `.mica/config.toml`, `.mica/templates`,
//! `Inbox/` and `Assets/` defaults, conflicts and idempotence.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;
use std::path::Path;

use mica_core::{
    ConfigOverrides, VaultConfig, VaultConfigPatch, VaultIndex, VaultStore, apply_config_patch,
    list_templates, migrate_legacy_vault_layout, resolve_vault_config, search_notes,
};
use tempfile::TempDir;

fn write_file(root: &Path, rel: &str, content: &str) {
    let path = root.join(rel);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(path, content).unwrap();
}

fn read(root: &Path, rel: &str) -> String {
    fs::read_to_string(root.join(rel)).unwrap()
}

fn no_env(_: &str) -> Option<String> {
    None
}

#[test]
fn legacy_vault_migrates_config_templates_inbox_and_assets() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, ".mica.toml", "timezone = \"UTC\"\n");
    write_file(root, "templates/daily.md", "# Daily {{date}}\n");
    write_file(root, "templates/nested/deep.md", "# Deep\n");
    write_file(root, "inbox/2026-01-01-0900.md", "# Capture\n");
    write_file(root, "assets/pic.png", "png");
    write_file(
        root,
        "note.md",
        "---\ncover: assets/pic.png\n---\n# Note\n\n![[assets/pic.png]] and [capture](inbox/2026-01-01-0900.md)\n",
    );
    write_file(root, "sub/child.md", "# Child\n\n![pic](../assets/pic.png)\n");

    let (config, resolved) =
        resolve_vault_config(root, &ConfigOverrides::default(), no_env).unwrap();
    assert_eq!(config.timezone, "UTC");
    assert_eq!(resolved.inbox.directory.value, "Inbox");
    assert_eq!(resolved.attachments.directory.value, "Assets");
    assert_eq!(resolved.templates.directory.value, ".mica/templates");

    assert!(!root.join(".mica.toml").exists());
    assert_eq!(read(root, ".mica/config.toml"), "timezone = \"UTC\"\n");
    assert!(root.join(".mica/templates/daily.md").is_file());
    assert!(root.join(".mica/templates/nested/deep.md").is_file());
    assert!(!root.join("templates").exists());
    assert!(root.join("Inbox/2026-01-01-0900.md").is_file());
    assert!(!root.join("inbox").exists());
    assert!(root.join("Assets/pic.png").is_file());
    assert!(!root.join("assets").exists());

    // References follow the rename so existing notes keep resolving.
    let note = read(root, "note.md");
    assert!(note.contains("cover: Assets/pic.png"), "{note}");
    assert!(note.contains("![[Assets/pic.png]]"), "{note}");
    assert!(note.contains("(Inbox/2026-01-01-0900.md)"), "{note}");
    assert!(read(root, "sub/child.md").contains("(../Assets/pic.png)"));

    // Root holds only notes plus Inbox/Assets (and hidden .mica).
    let mut names: Vec<String> = fs::read_dir(root)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    assert_eq!(names, vec![".mica", "Assets", "Inbox", "note.md", "sub"]);

    // Templates are listable but never indexed, searched or folder-listed.
    let store = VaultStore::new(root, &config).unwrap();
    let templates = list_templates(&store, &config).unwrap();
    assert_eq!(templates.len(), 2);
    assert_eq!(templates[0].path, ".mica/templates/daily.md");
    let (index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    assert!(
        index
            .notes()
            .keys()
            .all(|id| !id.as_str().starts_with(".mica/"))
    );
    let hits = search_notes(&index, Some(&store), "Daily", &Default::default(), 10).unwrap();
    assert!(
        hits.iter()
            .all(|hit| !hit.note.id.as_str().starts_with(".mica/")),
        "{hits:?}"
    );
    let folders = store.list_folders().unwrap();
    assert!(folders.contains(&"Inbox".to_owned()), "{folders:?}");
    assert!(folders.contains(&"Assets".to_owned()), "{folders:?}");
    assert!(
        folders
            .iter()
            .all(|folder| folder != ".mica" && !folder.starts_with(".mica/")),
        "{folders:?}"
    );
}

#[test]
fn migration_is_idempotent_and_later_templates_folder_is_ordinary() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "templates/daily.md", "# Daily\n");
    write_file(root, "inbox/a.md", "# A\n");

    let first = migrate_legacy_vault_layout(root).unwrap();
    assert!(!first.actions.is_empty(), "{first:?}");
    assert!(first.conflicts.is_empty(), "{first:?}");
    let second = migrate_legacy_vault_layout(root).unwrap();
    assert!(second.is_empty(), "{second:?}");

    // A templates/ folder created after migration is an ordinary folder.
    write_file(root, "templates/later.md", "# Later\n");
    let third = migrate_legacy_vault_layout(root).unwrap();
    assert!(third.is_empty(), "{third:?}");
    assert!(root.join("templates/later.md").is_file());
    let (config, _) = resolve_vault_config(root, &ConfigOverrides::default(), no_env).unwrap();
    let store = VaultStore::new(root, &config).unwrap();
    let (index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    assert!(
        index
            .notes()
            .keys()
            .any(|id| id.as_str() == "templates/later.md")
    );
}

#[test]
fn fresh_vault_is_left_untouched() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "note.md", "# Note\n");
    let report = migrate_legacy_vault_layout(root).unwrap();
    assert!(report.is_empty(), "{report:?}");
    assert!(!root.join(".mica").exists());
    let (config, _) = resolve_vault_config(root, &ConfigOverrides::default(), no_env).unwrap();
    assert_eq!(config, VaultConfig::default());
    assert!(!root.join(".mica").exists());
}

#[test]
fn both_config_files_new_wins_and_legacy_is_parked() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, ".mica.toml", "timezone = \"UTC\"\n");
    write_file(root, ".mica/config.toml", "timezone = \"Asia/Tokyo\"\n");

    let (config, _) = resolve_vault_config(root, &ConfigOverrides::default(), no_env).unwrap();
    assert_eq!(config.timezone, "Asia/Tokyo");
    assert!(!root.join(".mica.toml").exists());
    assert_eq!(read(root, ".mica/legacy-config.toml"), "timezone = \"UTC\"\n");
    assert_eq!(
        read(root, ".mica/config.toml"),
        "timezone = \"Asia/Tokyo\"\n"
    );
}

#[test]
fn both_config_files_with_backup_taken_keeps_legacy_ignored() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, ".mica.toml", "timezone = \"UTC\"\n");
    write_file(root, ".mica/config.toml", "timezone = \"Asia/Tokyo\"\n");
    write_file(root, ".mica/legacy-config.toml", "timezone = \"Europe/Paris\"\n");

    let report = migrate_legacy_vault_layout(root).unwrap();
    assert!(!report.conflicts.is_empty(), "{report:?}");
    // Nothing overwritten: legacy stays in place but is ignored.
    assert_eq!(read(root, ".mica.toml"), "timezone = \"UTC\"\n");
    assert_eq!(
        read(root, ".mica/legacy-config.toml"),
        "timezone = \"Europe/Paris\"\n"
    );
    let (config, _) = resolve_vault_config(root, &ConfigOverrides::default(), no_env).unwrap();
    assert_eq!(config.timezone, "Asia/Tokyo");
}

#[test]
fn template_conflicts_are_never_overwritten_and_retry() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "templates/daily.md", "# Legacy daily\n");
    write_file(root, "templates/only-legacy.md", "# Only legacy\n");
    write_file(root, ".mica/templates/daily.md", "# Current daily\n");

    let report = migrate_legacy_vault_layout(root).unwrap();
    assert!(!report.conflicts.is_empty(), "{report:?}");
    assert_eq!(read(root, ".mica/templates/daily.md"), "# Current daily\n");
    assert_eq!(read(root, "templates/daily.md"), "# Legacy daily\n");
    // Non-conflicting files still move.
    assert!(root.join(".mica/templates/only-legacy.md").is_file());

    // Resolve the conflict by hand; the next open finishes the migration.
    fs::remove_file(root.join("templates/daily.md")).unwrap();
    let report = migrate_legacy_vault_layout(root).unwrap();
    assert!(report.conflicts.is_empty(), "{report:?}");
    assert!(!root.join("templates").exists());
}

#[test]
fn both_inbox_and_assets_names_exist_both_are_kept() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "inbox/old.md", "# Old capture\n");
    write_file(root, "Inbox/new.md", "# New capture\n");
    write_file(root, "assets/old.png", "old");
    write_file(root, "Assets/new.png", "new");

    let report = migrate_legacy_vault_layout(root).unwrap();
    assert_eq!(report.conflicts.len(), 2, "{report:?}");
    assert!(root.join("inbox/old.md").is_file());
    assert!(root.join("Inbox/new.md").is_file());
    assert!(root.join("assets/old.png").is_file());
    assert!(root.join("Assets/new.png").is_file());
}

#[test]
fn custom_legacy_directories_are_honored_and_keys_rewritten() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(
        root,
        ".mica.toml",
        "[templates]\ndir = \"meta/tpl\"\n\n[attachments]\ndir = \"files\"\n",
    );
    write_file(root, "meta/tpl/daily.md", "# Daily\n");
    write_file(root, "files/pic.png", "png");
    write_file(root, "assets/stray.png", "stray");

    let (config, resolved) =
        resolve_vault_config(root, &ConfigOverrides::default(), no_env).unwrap();
    assert!(root.join(".mica/templates/daily.md").is_file());
    assert!(!root.join("meta/tpl").exists());
    // Explicit attachments directory is kept (not renamed to Assets), and an
    // unrelated assets/ folder is left alone.
    assert_eq!(config.attachments.directory, "files");
    assert_eq!(resolved.attachments.directory.value, "files");
    assert!(root.join("files/pic.png").is_file());
    assert!(root.join("assets/stray.png").is_file());
    assert!(!root.join("Assets").exists());
    // Legacy keys rewritten to the new spelling, templates section dropped.
    let raw = read(root, ".mica/config.toml");
    assert!(raw.contains("directory = \"files\""), "{raw}");
    assert!(!raw.contains("[templates]"), "{raw}");
    assert!(!raw.contains("dir ="), "{raw}");
}

#[test]
fn explicit_lowercase_inbox_and_assets_are_not_renamed() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(
        root,
        ".mica.toml",
        "[inbox]\ndirectory = \"inbox\"\n\n[attachments]\ndirectory = \"assets\"\n",
    );
    write_file(root, "inbox/a.md", "# A\n");
    write_file(root, "assets/pic.png", "png");

    let (config, _) = resolve_vault_config(root, &ConfigOverrides::default(), no_env).unwrap();
    assert_eq!(config.inbox.directory, "inbox");
    assert_eq!(config.attachments.directory, "assets");
    assert!(root.join("inbox/a.md").is_file());
    assert!(root.join("assets/pic.png").is_file());
    assert!(!root.join("Inbox").exists());
    assert!(!root.join("Assets").exists());
}

#[test]
fn settings_save_and_folder_icons_write_only_new_config_path() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, ".mica.toml", "timezone = \"UTC\"\n");
    write_file(root, "notes/a.md", "# A\n");

    let patch: VaultConfigPatch = serde_json::from_str(
        r#"{"inbox":{"directory":"Capture"},"attachments":{"directory":"Media"}}"#,
    )
    .unwrap();
    let (config, resolved) =
        apply_config_patch(root, &ConfigOverrides::default(), no_env, &patch).unwrap();
    assert_eq!(config.inbox.directory, "Capture");
    assert_eq!(config.attachments.directory, "Media");
    assert_eq!(resolved.inbox.directory.value, "Capture");
    assert!(!root.join(".mica.toml").exists());
    let raw = read(root, ".mica/config.toml");
    assert!(raw.contains("[inbox]"), "{raw}");
    assert!(raw.contains("directory = \"Capture\""), "{raw}");
    assert!(raw.contains("directory = \"Media\""), "{raw}");
    assert!(raw.contains("timezone = \"UTC\""), "{raw}");

    let store = VaultStore::new(root, &config).unwrap();
    mica_core::set_folder_icon(&store, "notes", Some("⭐")).unwrap();
    assert!(!root.join(".mica.toml").exists());
    let raw = read(root, ".mica/config.toml");
    assert!(raw.contains("[folders]"), "{raw}");
}

#[test]
fn renamed_directories_drive_capture_and_attachment_writes() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    let patch: VaultConfigPatch = serde_json::from_str(
        r#"{"inbox":{"directory":"Capture"},"attachments":{"directory":"Media"}}"#,
    )
    .unwrap();
    let (config, _) =
        apply_config_patch(root, &ConfigOverrides::default(), no_env, &patch).unwrap();
    let store = VaultStore::new(root, &config).unwrap();
    let (mut index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();

    let item = mica_core::capture_inbox_note(
        &store,
        &mut index,
        &config,
        &mica_core::InboxCaptureRequest {
            text: "hello".to_owned(),
            title: None,
            tags: Vec::new(),
        },
    )
    .unwrap();
    assert!(
        item.path.as_str().starts_with("Capture/"),
        "{}",
        item.path.as_str()
    );
    let groups = mica_core::list_inbox_groups_with_config(&index, &config);
    assert_eq!(groups.len(), 1);
    let archived = mica_core::archive_inbox_note(&store, &mut index, &item.id).unwrap();
    assert!(
        archived.to.starts_with("Capture/archive/"),
        "{}",
        archived.to
    );

    let saved =
        mica_core::save_attachment(&store, &config, Some("pic.png"), Some("image/png"), b"png")
            .unwrap();
    assert_eq!(saved.path, "Media/pic.png");
    assert!(root.join("Media/pic.png").is_file());
}

#[test]
fn directory_validation_rejects_overlap_and_hidden() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    for patch_json in [
        r#"{"inbox":{"directory":".mica/inbox"}}"#,
        r#"{"inbox":{"directory":"Assets"}}"#,
        r#"{"inbox":{"directory":"Assets/sub"}}"#,
        r#"{"attachments":{"directory":"Inbox"}}"#,
        r#"{"inbox":{"directory":"../escape"}}"#,
        r#"{"inbox":{"directory":"."}}"#,
        r#"{"templates":{"directory":"templates"}}"#,
    ] {
        let patch: VaultConfigPatch = serde_json::from_str(patch_json).unwrap();
        assert!(
            apply_config_patch(root, &ConfigOverrides::default(), no_env, &patch).is_err(),
            "{patch_json}"
        );
    }
    assert!(!root.join(".mica/config.toml").exists());
    assert!(!root.join(".mica.toml").exists());
}

#[test]
fn gitignore_and_commit_scope_cover_config_and_templates_only() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "note.md", "# Note\n");
    write_file(root, ".mica/config.toml", "timezone = \"UTC\"\n");
    write_file(root, ".mica/templates/daily.md", "# Daily\n");
    write_file(root, ".mica/write.lock", "lock");
    write_file(root, ".mica/trash/entry/content", "# Trashed\n");
    write_file(root, "Assets/pic.png", "png");

    let config = VaultConfig::default();
    mica_core::init_history(root, &config).unwrap();
    let gitignore = read(root, ".gitignore");
    assert!(
        gitignore.contains(".mica/*\n!.mica/config.toml\n!.mica/templates/\n!.mica/templates/**"),
        "{gitignore}"
    );
    assert!(gitignore.contains("Assets/"), "{gitignore}");

    let tracked = std::process::Command::new("git")
        .current_dir(root)
        .args(["ls-files"])
        .output()
        .unwrap();
    let tracked = String::from_utf8_lossy(&tracked.stdout).into_owned();
    assert!(tracked.contains(".mica/config.toml"), "{tracked}");
    assert!(tracked.contains(".mica/templates/daily.md"), "{tracked}");
    assert!(tracked.contains("note.md"), "{tracked}");
    assert!(!tracked.contains("write.lock"), "{tracked}");
    assert!(!tracked.contains("trash"), "{tracked}");
    assert!(!tracked.contains("Assets/pic.png"), "{tracked}");
}
