//! F1 core responsibility tests: vault time zone/locale, folder icons in `.mica.toml`,
//! and the core post-write auto-commit hook.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::time::{Duration, UNIX_EPOCH};

use mica_core::{
    AUTO_COMMIT_PENDING_FILE, CONFIG_FILE_NAME, ConfigOverrides, ConfigSource, CreateNoteOptions,
    HistoryConfigPatch, InboxCaptureRequest, MicaError, NoteId, VaultConfig, VaultConfigPatch,
    VaultIndex, VaultStore, apply_config_patch, capture_inbox_note_at, clear_auto_commit_pending,
    create_note, create_note_with_cursor_outcome_at, format_system_time_in_timezone, init_history,
    list_folder_icons, list_inbox_groups_with_config, mark_auto_commit_pending_at, move_folder,
    pending_auto_commit_since, resolve_vault_config, run_due_auto_commit, set_folder_icon,
    trash_folder,
};
use tempfile::TempDir;

fn write_file(root: &Path, rel: &str, content: &str) {
    let path = root.join(rel);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(path, content).unwrap();
}

fn no_env(_: &str) -> Option<String> {
    None
}

fn open(root: &Path, config: &VaultConfig) -> (VaultStore, VaultIndex) {
    let store = VaultStore::new(root, config).unwrap();
    let (index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    (store, index)
}

#[test]
fn timezone_and_locale_defaults_env_patch_and_secret_rejection() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    let cli = ConfigOverrides::default();

    let (config, resolved) = resolve_vault_config(root, &cli, no_env).unwrap();
    assert_eq!(config.timezone, "Asia/Shanghai");
    assert_eq!(config.locale, "zh-CN");
    assert_eq!(resolved.timezone.source, ConfigSource::Default);
    assert_eq!(resolved.locale.source, ConfigSource::Default);

    let env = |key: &str| match key {
        "MICA_TIMEZONE" => Some("America/New_York".to_owned()),
        "MICA_LOCALE" => Some("en".to_owned()),
        _ => None,
    };
    let (config, resolved) = resolve_vault_config(root, &cli, env).unwrap();
    assert_eq!(config.timezone, "America/New_York");
    assert_eq!(config.locale, "en");
    assert_eq!(resolved.timezone.source, ConfigSource::Env);
    assert_eq!(resolved.timezone.env_var.as_deref(), Some("MICA_TIMEZONE"));
    assert_eq!(resolved.locale.env_var.as_deref(), Some("MICA_LOCALE"));

    for (key, value) in [("MICA_TIMEZONE", "Mars/Olympus"), ("MICA_LOCALE", "fr")] {
        let err = resolve_vault_config(root, &cli, |name| (name == key).then(|| value.to_owned()))
            .unwrap_err();
        assert!(matches!(err, MicaError::InvalidOperation(_)), "{err:?}");
    }

    let patch = VaultConfigPatch {
        timezone: Some("UTC".to_owned()),
        locale: Some("en".to_owned()),
        ..VaultConfigPatch::default()
    };
    let (config, resolved) = apply_config_patch(root, &cli, no_env, &patch).unwrap();
    assert_eq!(config.timezone, "UTC");
    assert_eq!(config.locale, "en");
    assert_eq!(resolved.timezone.source, ConfigSource::File);
    let raw = fs::read_to_string(root.join(CONFIG_FILE_NAME)).unwrap();
    assert!(raw.contains("timezone = \"UTC\""), "{raw}");
    assert!(raw.contains("locale = \"en\""), "{raw}");

    let reset = VaultConfigPatch {
        timezone: Some("Asia/Shanghai".to_owned()),
        locale: Some("zh-CN".to_owned()),
        ..VaultConfigPatch::default()
    };
    apply_config_patch(root, &cli, no_env, &reset).unwrap();
    assert!(!root.join(CONFIG_FILE_NAME).exists());

    let env_tz = |key: &str| (key == "MICA_TIMEZONE").then(|| "UTC".to_owned());
    let err = apply_config_patch(root, &cli, env_tz, &patch).unwrap_err();
    assert!(matches!(err, MicaError::ConfigConflict(_)), "{err:?}");

    for raw in [
        r#"{"password":"secret"}"#,
        r#"{"api_token":"secret"}"#,
        r#"{"username":"me"}"#,
    ] {
        assert!(serde_json::from_str::<VaultConfigPatch>(raw).is_err());
    }
}

#[test]
fn templates_and_inbox_use_vault_timezone_and_locale() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(
        root,
        ".mica/templates/daily.md",
        "---\ntitle_format: \"{{weekday}} {{date}}\"\n---\n# {{title}}\n\n{{date}} {{weekday}}\n",
    );
    let config = VaultConfig {
        timezone: "Asia/Shanghai".to_owned(),
        locale: "zh-CN".to_owned(),
        ..VaultConfig::default()
    };
    let (store, mut index) = open(root, &config);
    let when = UNIX_EPOCH + Duration::from_secs(1_798_153_500); // 2026-12-24T23:05:00Z
    let options = CreateNoteOptions {
        template: Some("daily".to_owned()),
        path: Some(NoteId::new("journal/entry.md").unwrap()),
        ..CreateNoteOptions::default()
    };
    let outcome =
        create_note_with_cursor_outcome_at(&store, &mut index, &config, &options, when).unwrap();
    let content = fs::read_to_string(root.join("journal/entry.md")).unwrap();
    assert_eq!(outcome.value.0.title, "星期五 2026-12-25");
    assert!(content.contains("2026-12-25 星期五"), "{content}");
    assert!(
        content.contains("created: 2026-12-24T23:05:00Z"),
        "{content}"
    );

    let utc_config = VaultConfig {
        timezone: "UTC".to_owned(),
        locale: "en".to_owned(),
        ..VaultConfig::default()
    };
    let options = CreateNoteOptions {
        template: Some("daily".to_owned()),
        path: Some(NoteId::new("journal/utc.md").unwrap()),
        ..CreateNoteOptions::default()
    };
    create_note_with_cursor_outcome_at(&store, &mut index, &utc_config, &options, when).unwrap();
    let content = fs::read_to_string(root.join("journal/utc.md")).unwrap();
    assert!(content.contains("2026-12-24 Thursday"), "{content}");

    let req = InboxCaptureRequest {
        text: "Morning thought".to_owned(),
        title: None,
        tags: vec![],
    };
    let item = capture_inbox_note_at(&store, &mut index, &config, &req, when).unwrap();
    assert_eq!(item.id, "2026-12-25-0705");
    assert_eq!(item.created, "2026-12-24T23:05:00Z");
    let later = UNIX_EPOCH + Duration::from_secs(1_798_246_800); // 2026-12-26T01:00:00Z
    let second = capture_inbox_note_at(&store, &mut index, &config, &req, later).unwrap();
    assert_eq!(second.id, "2026-12-26-0900");

    let groups = list_inbox_groups_with_config(&index, &config);
    let dates: Vec<&str> = groups.iter().map(|group| group.date.as_str()).collect();
    assert_eq!(dates, vec!["2026-12-26", "2026-12-25"]);
    let utc_groups = list_inbox_groups_with_config(&index, &utc_config);
    let utc_dates: Vec<&str> = utc_groups.iter().map(|group| group.date.as_str()).collect();
    assert_eq!(utc_dates, vec!["2026-12-26", "2026-12-24"]);
}

#[test]
fn folder_icons_live_in_mica_toml_migrate_legacy_and_follow_moves() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    fs::create_dir_all(root.join("legacy/sub")).unwrap();
    fs::create_dir_all(root.join("fresh")).unwrap();
    write_file(root, CONFIG_FILE_NAME, "timezone = \"UTC\"\n");
    write_file(
        root,
        ".mica/folder-icons.toml",
        "[icons]\n\"legacy\" = \"📦\"\n\"legacy/sub\" = \"📁\"\n",
    );
    let config = VaultConfig::load(root).unwrap();
    let (store, mut index) = open(root, &config);

    let icons = list_folder_icons(&store).unwrap();
    assert_eq!(icons.get("legacy").map(String::as_str), Some("📦"));
    assert_eq!(icons.get("legacy/sub").map(String::as_str), Some("📁"));
    assert!(!root.join(".mica/folder-icons.toml").exists());
    let raw = fs::read_to_string(root.join(CONFIG_FILE_NAME)).unwrap();
    assert!(raw.contains("timezone = \"UTC\""), "{raw}");
    assert!(raw.contains("[folders]"), "{raw}");
    assert!(raw.contains("legacy = \"📦\""), "{raw}");

    set_folder_icon(&store, "fresh", Some("⭐")).unwrap();
    let loaded = VaultConfig::load(root).unwrap();
    assert_eq!(loaded.timezone, "UTC");
    assert_eq!(loaded.folders.get("fresh").map(String::as_str), Some("⭐"));
    assert_eq!(loaded.folders.get("legacy").map(String::as_str), Some("📦"));
    assert!(!root.join(".mica/folder-icons.toml").exists());

    move_folder(&store, &mut index, "legacy", "renamed").unwrap();
    let icons = list_folder_icons(&store).unwrap();
    assert!(!icons.contains_key("legacy"));
    assert_eq!(icons.get("renamed").map(String::as_str), Some("📦"));
    assert_eq!(icons.get("renamed/sub").map(String::as_str), Some("📁"));

    trash_folder(&store, &mut index, "renamed").unwrap();
    let icons = list_folder_icons(&store).unwrap();
    assert!(!icons.contains_key("renamed"));
    assert_eq!(icons.get("fresh").map(String::as_str), Some("⭐"));

    // Config patches preserve the `[folders]` table.
    let patch = VaultConfigPatch {
        locale: Some("en".to_owned()),
        ..VaultConfigPatch::default()
    };
    apply_config_patch(root, &ConfigOverrides::default(), no_env, &patch).unwrap();
    let raw = fs::read_to_string(root.join(CONFIG_FILE_NAME)).unwrap();
    assert!(raw.contains("locale = \"en\""), "{raw}");
    assert!(raw.contains("[folders]"), "{raw}");
    assert!(raw.contains("fresh = \"⭐\""), "{raw}");
    let loaded = VaultConfig::load(root).unwrap();
    assert_eq!(
        loaded.folders,
        BTreeMap::from([("fresh".to_owned(), "⭐".to_owned())])
    );
}

#[test]
fn auto_commit_hook_registers_pending_and_commits_after_debounce() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "seed.md", "# Seed\n");
    let config = VaultConfig {
        timezone: "Asia/Shanghai".to_owned(),
        ..VaultConfig::default()
    };
    init_history(root, &config).unwrap();
    let (store, mut index) = open(root, &config);
    let options = CreateNoteOptions {
        title: "Hooked".to_owned(),
        path: Some(NoteId::new("hooked.md").unwrap()),
        ..CreateNoteOptions::default()
    };
    create_note(&store, &mut index, &config, &options).unwrap();
    assert!(root.join(AUTO_COMMIT_PENDING_FILE).exists());
    let since = pending_auto_commit_since(root).unwrap().unwrap();

    let early = run_due_auto_commit(
        root,
        &config,
        Duration::from_secs(300),
        since + Duration::from_secs(10),
    )
    .unwrap();
    assert!(!early.committed);
    assert_eq!(early.skipped_reason.as_deref(), Some("debouncing"));

    let now = UNIX_EPOCH + Duration::from_secs(1_767_225_600); // 2026-01-01T00:00:00Z
    mark_auto_commit_pending_at(root, now - Duration::from_secs(301)).unwrap();
    let outcome = run_due_auto_commit(root, &config, Duration::from_secs(300), now).unwrap();
    assert!(outcome.committed, "{outcome:?}");
    assert_eq!(outcome.changed_files, 1);
    assert!(!root.join(AUTO_COMMIT_PENDING_FILE).exists());
    let expected_stamp =
        format_system_time_in_timezone(now, "Asia/Shanghai", "YYYY-MM-DD HH:MM").unwrap();
    let message = String::from_utf8(
        std::process::Command::new("git")
            .current_dir(root)
            .args(["log", "-1", "--format=%s"])
            .output()
            .unwrap()
            .stdout,
    )
    .unwrap();
    assert_eq!(
        message.trim(),
        format!("mica: {expected_stamp}, 1 files changed")
    );

    let clean = run_due_auto_commit(root, &config, Duration::from_secs(300), now).unwrap();
    assert!(!clean.committed);
    assert_eq!(clean.skipped_reason.as_deref(), Some("no_pending"));

    // In-progress git operations keep the pending marker for a later retry.
    write_file(root, "seed.md", "# Seed v2\n");
    mark_auto_commit_pending_at(root, UNIX_EPOCH).unwrap();
    write_file(root, ".git/MERGE_HEAD", "deadbeef\n");
    let skipped = run_due_auto_commit(root, &config, Duration::from_secs(0), now).unwrap();
    assert!(!skipped.committed);
    assert_eq!(skipped.skipped_reason.as_deref(), Some("merge"));
    assert!(root.join(AUTO_COMMIT_PENDING_FILE).exists());
    fs::remove_file(root.join(".git/MERGE_HEAD")).unwrap();
    let retried = run_due_auto_commit(root, &config, Duration::from_secs(0), now).unwrap();
    assert!(retried.committed);
    assert!(!root.join(AUTO_COMMIT_PENDING_FILE).exists());

    // Disabling auto-commit stops registering new pending markers.
    let patch = VaultConfigPatch {
        history: Some(HistoryConfigPatch {
            auto_commit: Some(false),
            ..Default::default()
        }),
        ..VaultConfigPatch::default()
    };
    let (disabled, _) =
        apply_config_patch(root, &ConfigOverrides::default(), no_env, &patch).unwrap();
    clear_auto_commit_pending(root).unwrap();
    let options = CreateNoteOptions {
        title: "No hook".to_owned(),
        path: Some(NoteId::new("no-hook.md").unwrap()),
        ..CreateNoteOptions::default()
    };
    create_note(&store, &mut index, &disabled, &options).unwrap();
    assert!(!root.join(AUTO_COMMIT_PENDING_FILE).exists());
}
