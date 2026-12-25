//! H8 security tests: remote allowlist, git subprocess hardening and auto-push trust gate.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::Command;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use mica_core::{
    CONFIG_FILE_NAME, ConfigOverrides, ConfigSource, VaultConfig, auto_commit_vault, init_history,
    mark_auto_commit_pending_at, push_vault_remote, resolve_vault_config,
    run_due_auto_commit_local,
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

fn write_history_config(root: &Path, remote: &str, auto_push: bool) {
    write_file(
        root,
        CONFIG_FILE_NAME,
        &format!("[history]\nremote = \"{remote}\"\nauto_push = {auto_push}\n"),
    );
}

fn bare_commit_count(bare: &Path) -> usize {
    let output = Command::new("git")
        .args([
            "--git-dir",
            &bare.display().to_string(),
            "rev-list",
            "--all",
            "--count",
        ])
        .output()
        .unwrap();
    assert!(output.status.success());
    String::from_utf8_lossy(&output.stdout)
        .trim()
        .parse()
        .unwrap()
}

#[test]
fn remote_allowlist_rejects_injection_forms_from_env_file_and_push() {
    let invalid = [
        "ext::sh -c echo",
        "fd::",
        "--upload-pack=touch /tmp/pwn",
        "-oProxyCommand=sh -c id",
        "file:///tmp/x",
        "//example.com/x",
        "https://example.com/repo with space",
    ];
    for remote in invalid {
        let dir = TempDir::new().unwrap();
        let env_err = resolve_vault_config(dir.path(), &ConfigOverrides::default(), |key| {
            (key == "MICA_HISTORY_REMOTE").then(|| remote.to_owned())
        })
        .unwrap_err();
        let message = env_err.to_string();
        assert!(message.contains("history.remote"), "{remote:?}: {message}");
        assert!(!message.contains(remote), "{remote:?}: {message}");

        write_history_config(dir.path(), remote, false);
        let load_err = VaultConfig::load(dir.path()).unwrap_err();
        assert!(load_err.to_string().contains("history.remote"));
        let resolve_err =
            resolve_vault_config(dir.path(), &ConfigOverrides::default(), no_env).unwrap_err();
        assert!(resolve_err.to_string().contains("history.remote"));

        let push_err = push_vault_remote(&dir.path().join("missing"), remote).unwrap();
        assert!(push_err.contains("history.remote"), "{push_err}");
        assert!(!push_err.contains(remote), "{push_err}");
        assert!(!push_err.contains("failed to run git"), "{push_err}");
    }
}

#[test]
fn remote_allowlist_accepts_urls_scp_names_and_local_paths() {
    let allowed = [
        "https://example.com/repo.git",
        "HTTP://example.com/repo.git",
        "ssh://git@github.com/org/repo.git",
        "ssh://git@[::1]/repo.git",
        "git+ssh://git@github.com/org/repo.git",
        "ssh+git://git@github.com/org/repo.git",
        "git://example.com/repo.git",
        "git@github.com:org/repo.git",
        "origin",
        "upstream",
        "/srv/repo.git",
        "./repo.git",
        "../repo.git",
        "~/repo.git",
        "relative/path/repo.git",
    ];
    for remote in allowed {
        let dir = TempDir::new().unwrap();
        let (config, _) = resolve_vault_config(dir.path(), &ConfigOverrides::default(), |key| {
            (key == "MICA_HISTORY_REMOTE").then(|| remote.to_owned())
        })
        .unwrap();
        assert_eq!(config.history.remote.as_deref(), Some(remote));
    }
}

#[test]
fn git_hooks_are_not_executed_during_auto_commit() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "note.md", "# Note\n\nv1\n");
    let config = VaultConfig::default();
    init_history(root, &config).unwrap();

    let sentinel = root.join("hook-touched");
    let hook = root.join(".git/hooks/pre-commit");
    write_file(
        root,
        ".git/hooks/pre-commit",
        &format!("#!/bin/sh\ntouch '{}'\n", sentinel.display()),
    );
    fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();

    write_file(root, "note.md", "# Note\n\nv2\n");
    let outcome = auto_commit_vault(root, &config).unwrap();
    assert!(outcome.committed);
    assert!(!sentinel.exists(), "pre-commit hook should not run");
}

#[test]
fn file_sourced_auto_push_requires_env_confirmation_and_reports_reason() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "note.md", "# Note\n\nv1\n");
    init_history(root, &VaultConfig::default()).unwrap();

    let remote_dir = TempDir::new().unwrap();
    let bare = remote_dir.path().join("remote.git");
    let bare_str = bare.display().to_string();
    let init = Command::new("git")
        .args(["init", "--bare", "-q", &bare_str])
        .output()
        .unwrap();
    assert!(init.status.success());
    write_history_config(root, &bare_str, true);

    let (blocked_config, resolved) =
        resolve_vault_config(root, &ConfigOverrides::default(), no_env).unwrap();
    assert!(resolved.history.auto_push.value);
    assert_eq!(resolved.history.auto_push.source, ConfigSource::File);
    let reason = resolved
        .history
        .auto_push_blocked_reason
        .as_deref()
        .unwrap();
    assert!(reason.contains(".mica/config.toml"), "{reason}");
    assert!(reason.contains("MICA_HISTORY_AUTO_PUSH=1"), "{reason}");
    assert!(!blocked_config.history.auto_push);
    assert!(blocked_config.history_auto_push_blocked_reason.is_some());
    assert_eq!(bare_commit_count(&bare), 0);

    write_file(root, "note.md", "# Note\n\nv2\n");
    let outcome = auto_commit_vault(root, &blocked_config).unwrap();
    assert!(outcome.committed);
    let push_error = outcome.push_error.as_deref().unwrap();
    assert!(
        push_error.contains("MICA_HISTORY_AUTO_PUSH=1"),
        "{push_error}"
    );
    assert!(push_error.contains(".mica/config.toml"), "{push_error}");
    assert_eq!(bare_commit_count(&bare), 0);

    write_file(root, "note.md", "# Note\n\nv3\n");
    mark_auto_commit_pending_at(root, UNIX_EPOCH).unwrap();
    let due = run_due_auto_commit_local(root, &blocked_config, Duration::ZERO, SystemTime::now())
        .unwrap();
    assert!(due.committed);
    assert!(
        due.push_error
            .as_deref()
            .is_some_and(|err| err.contains("MICA_HISTORY_AUTO_PUSH=1"))
    );
    assert_eq!(bare_commit_count(&bare), 0);

    let env = |key: &str| (key == "MICA_HISTORY_AUTO_PUSH").then(|| "1".to_owned());
    let (confirmed_config, confirmed_resolved) =
        resolve_vault_config(root, &ConfigOverrides::default(), env).unwrap();
    assert!(confirmed_resolved.history.auto_push.value);
    assert_eq!(
        confirmed_resolved.history.auto_push.source,
        ConfigSource::Env
    );
    assert!(
        confirmed_resolved
            .history
            .auto_push_blocked_reason
            .is_none()
    );
    assert!(confirmed_config.history.auto_push);
    assert!(confirmed_config.history_auto_push_blocked_reason.is_none());

    write_file(root, "note.md", "# Note\n\nv4\n");
    let outcome = auto_commit_vault(root, &confirmed_config).unwrap();
    assert!(outcome.committed);
    assert!(outcome.push_error.is_none(), "{:?}", outcome.push_error);
    assert!(bare_commit_count(&bare) > 0);
}

#[test]
fn env_sourced_auto_push_and_remote_push_directly() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "note.md", "# Note\n\nv1\n");
    init_history(root, &VaultConfig::default()).unwrap();

    let remote_dir = TempDir::new().unwrap();
    let bare = remote_dir.path().join("remote.git");
    let bare_str = bare.display().to_string();
    let init = Command::new("git")
        .args(["init", "--bare", "-q", &bare_str])
        .output()
        .unwrap();
    assert!(init.status.success());
    let config = resolve_vault_config(root, &ConfigOverrides::default(), |key| match key {
        "MICA_HISTORY_REMOTE" => Some(bare_str.clone()),
        "MICA_HISTORY_AUTO_PUSH" => Some("true".to_owned()),
        _ => None,
    })
    .unwrap()
    .0;
    assert!(config.history.auto_push);
    assert!(config.history_auto_push_blocked_reason.is_none());

    write_file(root, "note.md", "# Note\n\nv2\n");
    let outcome = auto_commit_vault(root, &config).unwrap();
    assert!(outcome.committed);
    assert!(outcome.push_error.is_none(), "{:?}", outcome.push_error);
    assert!(bare_commit_count(&bare) > 0);
}
