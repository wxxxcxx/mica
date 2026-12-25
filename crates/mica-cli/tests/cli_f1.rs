//! CLI coverage for F1: config timezone/locale, folder icons in `.mica.toml`,
//! and the core post-write auto-commit hook invoked through CLI commands.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod common;

use std::fs;
use std::path::Path;
use std::process::Command;

use common::{dir_str, mica, mica_with_env, run, stderr, stdout, write_file};
use mica_core::CONFIG_FILE_NAME;
use serde_json::Value;
use tempfile::TempDir;

fn git(root: &Path, args: &[&str]) -> String {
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

#[test]
fn config_cli_round_trips_timezone_locale_and_reports_env_source() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    let out = run(&[
        "config",
        "set",
        "timezone=UTC",
        "locale=en",
        dir_str(&dir),
        "--json",
    ]);
    let resolved: Value = serde_json::from_str(&stdout(&out)).unwrap();
    assert_eq!(resolved["timezone"]["value"], "UTC");
    assert_eq!(resolved["timezone"]["source"], "file");
    assert_eq!(resolved["locale"]["value"], "en");
    assert_eq!(resolved["locale"]["source"], "file");
    let raw = fs::read_to_string(root.join(CONFIG_FILE_NAME)).unwrap();
    assert!(raw.contains("timezone = \"UTC\""), "{raw}");
    assert!(raw.contains("locale = \"en\""), "{raw}");

    let env_out = mica_with_env(
        &["config", "get", dir_str(&dir), "--json"],
        &[
            ("MICA_TIMEZONE", "America/New_York"),
            ("MICA_LOCALE", "zh-CN"),
        ],
    );
    assert!(env_out.status.success(), "{}", stderr(&env_out));
    let env_config: Value = serde_json::from_str(&stdout(&env_out)).unwrap();
    assert_eq!(env_config["timezone"]["value"], "America/New_York");
    assert_eq!(env_config["timezone"]["source"], "env");
    assert_eq!(env_config["timezone"]["env_var"], "MICA_TIMEZONE");
    assert_eq!(env_config["locale"]["value"], "zh-CN");
    assert_eq!(env_config["locale"]["source"], "env");

    let conflict = mica_with_env(
        &["config", "set", "timezone=Asia/Tokyo", dir_str(&dir)],
        &[("MICA_TIMEZONE", "America/New_York")],
    );
    assert!(!conflict.status.success());
    assert!(
        stderr(&conflict).contains("MICA_TIMEZONE"),
        "{}",
        stderr(&conflict)
    );

    let bad = mica(&["config", "set", "timezone=Mars/Olympus", dir_str(&dir)]);
    assert!(!bad.status.success());
    let secret = mica(&["config", "set", "password=leak", dir_str(&dir)]);
    assert!(!secret.status.success());
}

#[test]
fn folder_icon_cli_migrates_legacy_file_into_mica_toml() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    fs::create_dir_all(root.join("legacy")).unwrap();
    fs::create_dir_all(root.join("fresh")).unwrap();
    write_file(root, CONFIG_FILE_NAME, "timezone = \"UTC\"\n");
    write_file(
        root,
        ".mica/folder-icons.toml",
        "[icons]\nlegacy = \"📦\"\n",
    );

    let out = run(&["folder", "icon", "fresh", "⭐", dir_str(&dir), "--json"]);
    let entry: Value = serde_json::from_str(&stdout(&out)).unwrap();
    assert_eq!(entry["path"], "fresh");
    assert_eq!(entry["icon"], "⭐");
    assert!(!root.join(".mica/folder-icons.toml").exists());
    let raw = fs::read_to_string(root.join(CONFIG_FILE_NAME)).unwrap();
    assert!(raw.contains("timezone = \"UTC\""), "{raw}");
    assert!(raw.contains("[folders]"), "{raw}");
    assert!(raw.contains("legacy = \"📦\""), "{raw}");
    assert!(raw.contains("fresh = \"⭐\""), "{raw}");
}

#[test]
fn cli_writes_register_pending_and_next_invocation_commits_when_due() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "seed.md", "# Seed\n");
    run(&["history", "init", dir_str(&dir)]);
    assert_eq!(git(root, &["rev-list", "--count", "HEAD"]).trim(), "1");

    run(&["new", "Second", dir_str(&dir)]);
    let pending = root.join(".mica/auto-commit.pending");
    assert!(
        pending.exists(),
        "CLI write must register pending auto-commit"
    );
    assert_eq!(git(root, &["rev-list", "--count", "HEAD"]).trim(), "1");

    // Read-only CLI commands must not trigger auto-commit or push.
    fs::write(&pending, "0").unwrap();
    run(&["list", dir_str(&dir)]);
    assert_eq!(git(root, &["rev-list", "--count", "HEAD"]).trim(), "1");
    assert!(pending.exists());

    // A mutating CLI command flushes the due pending commit before writing.
    run(&["favorite", "second.md", dir_str(&dir)]);
    assert_eq!(git(root, &["rev-list", "--count", "HEAD"]).trim(), "2");
    let message = git(root, &["log", "-1", "--format=%s"]);
    assert!(message.trim().starts_with("mica: "), "{message}");
    let committed = git(root, &["show", "--name-only", "--format=", "HEAD"]);
    assert!(committed.contains("second.md"), "{committed}");
}

#[test]
fn env_auto_commit_false_prevents_pending_marker() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "seed.md", "# Seed\n");
    run(&["history", "init", dir_str(&dir)]);
    let out = mica_with_env(
        &["new", "No Pending", dir_str(&dir)],
        &[("MICA_HISTORY_AUTO_COMMIT", "false")],
    );
    assert!(out.status.success(), "{}", stderr(&out));
    assert!(!root.join(".mica/auto-commit.pending").exists());
}
