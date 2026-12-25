//! Tests for git-backed version history and `[history]` configuration.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;
use std::path::Path;
use std::process::Command;

use mica_core::{
    AttachmentsConfig, AttachmentsConfigPatch, CONFIG_FILE_NAME, ConfigOverrides, ConfigSource,
    HistoryConfig, HistoryConfigPatch, MicaError, NoteId, VaultConfig, VaultConfigPatch,
    VaultIndex, VaultStore, apply_config_patch, auto_commit_vault, get_note_detail, history_status,
    init_history, note_history, read_note_revision, resolve_vault_config, restore_note_revision,
    tracked_sensitive_warnings,
};
use tempfile::TempDir;

fn write_file(root: &Path, rel: &str, content: &str) {
    let path = root.join(rel);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(path, content).unwrap();
}

fn git_out(root: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .current_dir(root)
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).into_owned()
}

fn no_env(_: &str) -> Option<String> {
    None
}

#[test]
fn status_and_init_manage_gitignore_and_initial_commit() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "note.md", "# Note\n\nBody.\n");
    write_file(root, ".mica/internal.txt", "internal");
    write_file(root, "Assets/pic.png", "png");
    write_file(root, ".gitignore", "*.tmp\n# user line\n");
    let config = VaultConfig::default();
    let store = VaultStore::new(root, &config).unwrap();
    let id = NoteId::new("note.md").unwrap();

    let before = history_status(root, None, None).unwrap();
    assert!(!before.enabled);
    assert!(before.git_available);
    assert_eq!(before.dirty_files, 0);
    assert!(before.in_progress_op.is_none());
    assert!(matches!(
        note_history(&store, &id, 10).unwrap_err(),
        MicaError::InvalidOperation(_)
    ));
    assert!(matches!(
        read_note_revision(&store, &id, "deadbeef").unwrap_err(),
        MicaError::InvalidOperation(_)
    ));

    let status = init_history(root, &config).unwrap();
    assert!(status.enabled);
    assert_eq!(status.dirty_files, 0);
    assert!(status.in_progress_op.is_none());

    let gitignore = fs::read_to_string(root.join(".gitignore")).unwrap();
    assert!(gitignore.contains("*.tmp"));
    assert!(gitignore.contains("# user line"));
    assert!(gitignore.contains("# mica managed start"));
    assert!(
        gitignore.contains(".mica/*\n!.mica/config.toml\n!.mica/templates/\n!.mica/templates/**")
    );
    assert!(gitignore.contains("Assets/"));
    assert!(gitignore.contains("# mica managed end"));

    let tracked = git_out(root, &["ls-files"]);
    assert!(tracked.contains("note.md"));
    assert!(tracked.contains(".gitignore"));
    assert!(!tracked.contains("Assets/pic.png"));
    assert!(!tracked.contains(".mica/internal.txt"));

    let message = git_out(root, &["log", "-1", "--format=%s"]);
    assert_eq!(message.trim(), "mica: initial commit");
    let author = git_out(root, &["log", "-1", "--format=%an <%ae>"]);
    assert_eq!(author.trim(), "mica <mica@localhost>");

    let again = init_history(root, &config).unwrap_err();
    assert!(matches!(again, MicaError::InvalidOperation(_)));
}

#[test]
fn note_history_revision_and_restore_refresh_index() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "note.md", "# Note\n\nversion one\n");
    let config = VaultConfig::default();
    init_history(root, &config).unwrap();
    let store = VaultStore::new(root, &config).unwrap();
    let id = NoteId::new("note.md").unwrap();

    write_file(root, "note.md", "# Note\n\nversion two\n");
    let outcome = auto_commit_vault(root, &config).unwrap();
    assert!(outcome.committed);
    assert_eq!(outcome.changed_files, 1);
    let rev = outcome.rev.clone().unwrap();

    let commits = note_history(&store, &id, 50).unwrap();
    assert_eq!(commits.len(), 2);
    assert_eq!(commits[0].rev, rev);
    assert_eq!(commits[0].author_name, "mica");
    assert_eq!(commits[0].author_email, "mica@localhost");
    assert!(commits[0].message.starts_with("mica:"));
    assert_eq!(commits[0].rev.len(), 40);
    assert_eq!(commits[0].short_rev.len(), 7);

    let old_rev = commits[1].rev.clone();
    let old = read_note_revision(&store, &id, &old_rev).unwrap();
    assert_eq!(old.content, "# Note\n\nversion one\n");
    assert_eq!(old.path, id);
    assert_eq!(old.rev, old_rev);

    let limited = note_history(&store, &id, 1).unwrap();
    assert_eq!(limited.len(), 1);

    write_file(root, "note.md", "# Note\n\nversion three\n");
    let (mut index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    let report = restore_note_revision(&store, &mut index, &id, &old_rev).unwrap();
    assert!(report.restored);
    assert_eq!(report.rev, old_rev);
    assert_eq!(
        fs::read_to_string(root.join("note.md")).unwrap(),
        "# Note\n\nversion one\n"
    );
    let detail = get_note_detail(&index, &store, &id).unwrap().unwrap();
    assert_eq!(detail.content, "# Note\n\nversion one\n");

    for bad in ["--all", "../x", "abc", "zzzz", &"a".repeat(41)] {
        let err = read_note_revision(&store, &id, bad).unwrap_err();
        assert!(
            matches!(err, MicaError::InvalidOperation(_)),
            "rev {bad:?} -> {err:?}"
        );
        let err = restore_note_revision(&store, &mut index, &id, bad).unwrap_err();
        assert!(
            matches!(err, MicaError::InvalidOperation(_)),
            "restore rev {bad:?} -> {err:?}"
        );
    }
    let missing = read_note_revision(&store, &id, "deadbeef").unwrap_err();
    assert!(matches!(missing, MicaError::NoteNotFound(_)));
}

#[test]
fn auto_commit_skips_clean_and_in_progress_and_updates_gitignore() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "note.md", "# Note\n\nv1\n");
    write_file(root, ".gitignore", "custom/\n");
    let config = VaultConfig::default();
    init_history(root, &config).unwrap();

    let clean = auto_commit_vault(root, &config).unwrap();
    assert!(!clean.committed);
    assert_eq!(clean.changed_files, 0);
    assert_eq!(clean.skipped_reason.as_deref(), Some("clean"));
    assert!(clean.rev.is_none());
    assert!(clean.push_error.is_none());

    write_file(root, "note.md", "# Note\n\nv2\n");
    let outcome = auto_commit_vault(root, &config).unwrap();
    assert!(outcome.committed);
    assert_eq!(outcome.changed_files, 1);
    assert!(outcome.rev.is_some());
    let message = git_out(root, &["log", "-1", "--format=%s"]);
    assert!(message.contains("mica:"));
    assert!(message.contains("1 files changed"));
    let author = git_out(root, &["log", "-1", "--format=%an <%ae>"]);
    assert_eq!(author.trim(), "mica <mica@localhost>");

    fs::create_dir_all(root.join(".git")).unwrap();
    write_file(root, ".git/MERGE_HEAD", "deadbeef\n");
    write_file(root, "note.md", "# Note\n\nv3\n");
    let skipped = auto_commit_vault(root, &config).unwrap();
    assert!(!skipped.committed);
    assert_eq!(skipped.skipped_reason.as_deref(), Some("merge"));
    fs::remove_file(root.join(".git/MERGE_HEAD")).unwrap();

    write_file(root, "note.md", "# Note\n\nv4\n");
    let moved = VaultConfig {
        attachments: AttachmentsConfig {
            directory: "files/".to_owned(),
            paste_image: true,
        },
        ..VaultConfig::default()
    };
    let outcome = auto_commit_vault(root, &moved).unwrap();
    assert!(outcome.committed);
    let gitignore = fs::read_to_string(root.join(".gitignore")).unwrap();
    assert!(gitignore.contains("custom/"));
    assert!(
        gitignore.contains(".mica/*\n!.mica/config.toml\n!.mica/templates/\n!.mica/templates/**")
    );
    assert!(gitignore.contains("files/"));
    assert!(!gitignore.contains("Assets/"));

    let patch = VaultConfigPatch {
        attachments: Some(AttachmentsConfigPatch {
            directory: Some("media/".to_owned()),
            ..Default::default()
        }),
        ..VaultConfigPatch::default()
    };
    apply_config_patch(root, &ConfigOverrides::default(), no_env, &patch).unwrap();
    let gitignore = fs::read_to_string(root.join(".gitignore")).unwrap();
    assert!(gitignore.contains("custom/"));
    assert!(gitignore.contains("media/"));
    assert!(!gitignore.contains("files/"));
    assert_eq!(gitignore.matches("# mica managed start").count(), 1);
}

#[test]
fn auto_push_failure_is_reported_and_bare_remote_succeeds() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "note.md", "# Note\n\nv1\n");
    let base = VaultConfig::default();
    init_history(root, &base).unwrap();

    write_file(root, "note.md", "# Note\n\nv2\n");
    let failing = VaultConfig {
        history: HistoryConfig {
            remote: Some(dir.path().join("missing-remote.git").display().to_string()),
            auto_push: true,
            auto_commit: true,
        },
        ..VaultConfig::default()
    };
    let outcome = auto_commit_vault(root, &failing).unwrap();
    assert!(outcome.committed);
    assert!(outcome.rev.is_some());
    assert!(
        outcome
            .push_error
            .as_deref()
            .is_some_and(|err| !err.is_empty())
    );
    let head = git_out(root, &["rev-parse", "HEAD"]);
    assert_eq!(head.trim(), outcome.rev.unwrap());

    let remote_dir = TempDir::new().unwrap();
    let bare = remote_dir.path().join("remote.git");
    let bare_str = bare.display().to_string();
    let init = Command::new("git")
        .args(["init", "--bare", "-q", &bare_str])
        .output()
        .unwrap();
    assert!(init.status.success());

    write_file(root, "note.md", "# Note\n\nv3\n");
    let working = VaultConfig {
        history: HistoryConfig {
            remote: Some(bare_str),
            auto_push: true,
            auto_commit: true,
        },
        ..VaultConfig::default()
    };
    let outcome = auto_commit_vault(root, &working).unwrap();
    assert!(outcome.committed);
    assert!(outcome.push_error.is_none());
    let remote_log = git_out(
        remote_dir.path(),
        &["--git-dir", "remote.git", "log", "--all", "--format=%s"],
    );
    assert!(remote_log.contains("mica:"));
}

#[test]
fn config_env_and_patch_handle_history_section() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    let cli = ConfigOverrides::default();

    let (config, resolved) = resolve_vault_config(root, &cli, |key| match key {
        "MICA_HISTORY_REMOTE" => Some("  origin  ".to_owned()),
        "MICA_HISTORY_AUTO_PUSH" => Some("1".to_owned()),
        "MICA_HISTORY_AUTO_COMMIT" => Some("false".to_owned()),
        _ => None,
    })
    .unwrap();
    assert_eq!(config.history.remote.as_deref(), Some("origin"));
    assert!(config.history.auto_push);
    assert!(!config.history.auto_commit);
    assert_eq!(resolved.history.auto_commit.source, ConfigSource::Env);
    assert_eq!(resolved.history.remote.source, ConfigSource::Env);
    assert_eq!(
        resolved.history.remote.env_var.as_deref(),
        Some("MICA_HISTORY_REMOTE")
    );
    assert_eq!(resolved.history.auto_push.source, ConfigSource::Env);
    assert_eq!(
        resolved.history.auto_push.env_var.as_deref(),
        Some("MICA_HISTORY_AUTO_PUSH")
    );

    let (config, _) = resolve_vault_config(root, &cli, |key| match key {
        "MICA_HISTORY_REMOTE" => Some("   ".to_owned()),
        "MICA_HISTORY_AUTO_PUSH" => Some("false".to_owned()),
        "MICA_HISTORY_AUTO_COMMIT" => Some("true".to_owned()),
        _ => None,
    })
    .unwrap();
    assert!(config.history.remote.is_none());
    assert!(!config.history.auto_push);
    assert!(config.history.auto_commit);

    let err = resolve_vault_config(root, &cli, |key| match key {
        "MICA_HISTORY_AUTO_PUSH" => Some("maybe".to_owned()),
        _ => None,
    })
    .unwrap_err();
    assert!(matches!(err, MicaError::InvalidOperation(_)));

    let patch = VaultConfigPatch {
        history: Some(HistoryConfigPatch {
            remote: Some("upstream".to_owned()),
            auto_push: Some(true),
            auto_commit: Some(false),
        }),
        ..VaultConfigPatch::default()
    };
    let (config, resolved) = apply_config_patch(root, &cli, no_env, &patch).unwrap();
    assert_eq!(config.history.remote.as_deref(), Some("upstream"));
    // File-sourced auto_push is gated: resolved keeps the request, effective config suppresses push.
    assert!(!config.history.auto_push);
    assert!(resolved.history.auto_push.value);
    assert_eq!(resolved.history.auto_push.source, ConfigSource::File);
    assert!(resolved.history.auto_push_blocked_reason.is_some());
    assert!(!config.history.auto_commit);
    assert_eq!(resolved.history.remote.source, ConfigSource::File);
    let raw = fs::read_to_string(root.join(CONFIG_FILE_NAME)).unwrap();
    assert!(raw.contains("[history]"));
    assert!(raw.contains("remote = \"upstream\""));
    assert!(raw.contains("auto_push = true"));
    assert!(raw.contains("auto_commit = false"));

    let clear = VaultConfigPatch {
        history: Some(HistoryConfigPatch {
            remote: Some(String::new()),
            auto_push: Some(false),
            auto_commit: Some(true),
        }),
        ..VaultConfigPatch::default()
    };
    let (config, resolved) = apply_config_patch(root, &cli, no_env, &clear).unwrap();
    assert!(config.history.remote.is_none());
    assert!(!config.history.auto_push);
    assert!(config.history.auto_commit);
    assert_eq!(resolved.history.remote.source, ConfigSource::Default);
    let raw = fs::read_to_string(root.join(CONFIG_FILE_NAME)).unwrap_or_default();
    assert!(!raw.contains("[history]"));
}

#[test]
fn restore_auto_commits_uncommitted_note_changes_before_overwriting() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "note.md", "# Note\n\nv1\n");
    let config = VaultConfig::default();
    init_history(root, &config).unwrap();
    let store = VaultStore::new(root, &config).unwrap();
    let id = NoteId::new("note.md").unwrap();
    let v1_rev = git_out(root, &["rev-parse", "HEAD"]).trim().to_owned();

    write_file(root, "note.md", "# Note\n\nv2\n");
    write_file(root, "note.md", "# Note\n\nuncommitted v3\n");
    let (mut index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    let report = restore_note_revision(&store, &mut index, &id, &v1_rev).unwrap();
    assert!(report.restored);
    let backup_rev = report.pre_restore_commit.clone().unwrap();
    assert_eq!(
        read_note_revision(&store, &id, &backup_rev)
            .unwrap()
            .content,
        "# Note\n\nuncommitted v3\n"
    );
    assert_eq!(
        fs::read_to_string(root.join("note.md")).unwrap(),
        "# Note\n\nv1\n"
    );
}

#[test]
fn init_recovers_partial_git_init_without_initial_commit() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "note.md", "# Note\n");
    let output = Command::new("git")
        .current_dir(root)
        .args(["init", "-q"])
        .output()
        .unwrap();
    assert!(output.status.success());
    let config = VaultConfig::default();
    let status = init_history(root, &config).unwrap();
    assert!(status.enabled);
    assert!(git_out(root, &["ls-files"]).contains("note.md"));
    assert_eq!(
        git_out(root, &["log", "-1", "--format=%s"]).trim(),
        "mica: initial commit"
    );
}

#[test]
fn auto_commit_only_stages_markdown_and_config_not_sensitive_or_user_staged_files() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "note.md", "# Note\n\nv1\n");
    write_file(root, ".env", "SECRET=one\n");
    write_file(root, "scratch.txt", "keep me out\n");
    let config = VaultConfig::default();
    init_history(root, &config).unwrap();
    let tracked = git_out(root, &["ls-files"]);
    assert!(tracked.contains("note.md"));
    assert!(!tracked.contains(".env"), "{tracked}");
    assert!(!tracked.contains("scratch.txt"), "{tracked}");

    // Manually track .env to exercise the sensitive-file warning path.
    let add_env = Command::new("git")
        .current_dir(root)
        .args(["add", ".env"])
        .output()
        .unwrap();
    assert!(add_env.status.success());
    let commit_env = Command::new("git")
        .current_dir(root)
        .args([
            "-c",
            "user.name=u",
            "-c",
            "user.email=u@e",
            "commit",
            "-q",
            "-m",
            "track env",
        ])
        .output()
        .unwrap();
    assert!(commit_env.status.success());
    let status = history_status(root, None, None).unwrap();
    assert!(
        status
            .warnings
            .iter()
            .any(|warning| warning.contains(".env")),
        "warnings: {:?}",
        status.warnings
    );
    assert!(
        tracked_sensitive_warnings(root)
            .unwrap()
            .iter()
            .any(|warning| warning.contains(".env"))
    );

    write_file(root, "note.md", "# Note\n\nv2\n");
    write_file(root, "new-note.md", "# New\n");
    write_file(root, ".mica/config.toml", "ignore = [\"drafts\"]\n");
    write_file(root, ".env", "SECRET=two\n");
    write_file(root, "scratch.txt", "user staged change\n");
    let stage_user = Command::new("git")
        .current_dir(root)
        .args(["add", "scratch.txt"])
        .output()
        .unwrap();
    assert!(stage_user.status.success());

    let outcome = auto_commit_vault(root, &config).unwrap();
    assert!(outcome.committed);
    assert_eq!(outcome.changed_files, 3);
    let committed_files = git_out(root, &["show", "--name-only", "--format=", "HEAD"]);
    assert!(committed_files.contains("note.md"), "{committed_files}");
    assert!(committed_files.contains("new-note.md"), "{committed_files}");
    assert!(
        committed_files.contains(".mica/config.toml"),
        "{committed_files}"
    );
    assert!(!committed_files.contains(".env"), "{committed_files}");
    assert!(
        !committed_files.contains("scratch.txt"),
        "{committed_files}"
    );
    assert!(!committed_files.contains("write.lock"), "{committed_files}");

    let env_head = git_out(root, &["show", "HEAD:.env"]);
    assert_eq!(env_head, "SECRET=one\n");
    let porcelain = git_out(root, &["status", "--porcelain"]);
    assert!(porcelain.contains(".env"), "{porcelain}");
    assert!(porcelain.contains("scratch.txt"), "{porcelain}");
}

#[test]
fn note_history_follows_git_renames() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "old.md", "# Old\n\nInitial body.\n");
    let config = VaultConfig::default();
    let store = VaultStore::new(root, &config).unwrap();
    init_history(root, &config).unwrap();
    git_out(root, &["mv", "old.md", "new.md"]);
    git_out(root, &["commit", "-m", "rename note"]);

    let commits = note_history(&store, &NoteId::new("new.md").unwrap(), 10).unwrap();
    assert!(
        commits.len() >= 2,
        "expected rename commit and prior history: {commits:?}"
    );
    assert!(
        commits
            .iter()
            .any(|commit| commit.message.contains("rename note"))
    );
}

#[test]
fn auto_commit_excludes_hidden_directory_markdown() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "note.md", "# Note\n");
    write_file(root, ".obsidian/plugins/demo.md", "# Plugin\n");
    write_file(root, "notes/.hidden/secret.md", "# Secret\n");
    let config = VaultConfig::default();
    init_history(root, &config).unwrap();
    let tracked = git_out(root, &["ls-files"]);
    assert!(tracked.contains("note.md"), "{tracked}");
    assert!(!tracked.contains(".obsidian"), "{tracked}");
    assert!(!tracked.contains(".hidden"), "{tracked}");

    write_file(root, ".obsidian/plugins/demo.md", "# Plugin v2\n");
    write_file(root, "notes/.hidden/secret.md", "# Secret v2\n");
    let outcome = auto_commit_vault(root, &config).unwrap();
    assert!(!outcome.committed, "{outcome:?}");
    assert_eq!(outcome.skipped_reason.as_deref(), Some("clean"));
    assert_eq!(git_out(root, &["rev-list", "--count", "HEAD"]).trim(), "1");
}
