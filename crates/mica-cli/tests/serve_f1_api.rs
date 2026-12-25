//! HTTP coverage for F1: vault timezone/locale config, inbox grouping and folder icons.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod common;

use std::fs;

use common::{TestServer, write_file};
use mica_core::CONFIG_FILE_NAME;
use serde_json::{Value, json};
use tempfile::TempDir;

#[test]
fn config_api_exposes_and_updates_timezone_and_locale() {
    let dir = TempDir::new().unwrap();
    let server = TestServer::start(dir.path());
    let config = server.json("/api/config");
    assert_eq!(config["timezone"]["value"], "Asia/Shanghai");
    assert_eq!(config["timezone"]["source"], "default");
    assert_eq!(config["locale"]["value"], "zh-CN");
    assert_eq!(config["locale"]["source"], "default");

    let (status, updated) = server.call(
        "PUT",
        "/api/config",
        Some(json!({"timezone": "UTC", "locale": "en"})),
    );
    assert_eq!(status, 200, "{updated}");
    assert_eq!(updated["timezone"]["value"], "UTC");
    assert_eq!(updated["timezone"]["source"], "file");
    assert_eq!(updated["locale"]["value"], "en");
    let raw = fs::read_to_string(dir.path().join(CONFIG_FILE_NAME)).unwrap();
    assert!(raw.contains("timezone = \"UTC\""), "{raw}");
    assert!(raw.contains("locale = \"en\""), "{raw}");

    let (status, _) = server.call(
        "PUT",
        "/api/config",
        Some(json!({"timezone": "Mars/Olympus"})),
    );
    assert_eq!(status, 400);
    let (status, _) = server.call("PUT", "/api/config", Some(json!({"password": "secret"})));
    assert_eq!(status, 400);

    let env_dir = TempDir::new().unwrap();
    let env_server = TestServer::start_with_env(env_dir.path(), &[("MICA_TIMEZONE", "UTC")]);
    let env_config = env_server.json("/api/config");
    assert_eq!(env_config["timezone"]["value"], "UTC");
    assert_eq!(env_config["timezone"]["source"], "env");
    let (status, _) = env_server.call(
        "PUT",
        "/api/config",
        Some(json!({"timezone": "Asia/Tokyo"})),
    );
    assert_eq!(status, 409);
}

#[test]
fn inbox_grouping_and_folder_icons_follow_vault_config() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, CONFIG_FILE_NAME, "timezone = \"Asia/Shanghai\"\n");
    write_file(
        root,
        "inbox/a.md",
        "---\ntitle: A\ncreated: 2026-12-24T23:05:00Z\n---\n\n# A\n",
    );
    write_file(
        root,
        "inbox/b.md",
        "---\ntitle: B\ncreated: 2026-12-25T01:30:00Z\n---\n\n# B\n",
    );
    write_file(
        root,
        "inbox/c.md",
        "---\ntitle: C\ncreated: 2026-12-25T17:00:00Z\n---\n\n# C\n",
    );
    fs::create_dir_all(root.join("legacy")).unwrap();
    fs::create_dir_all(root.join("fresh")).unwrap();
    write_file(
        root,
        ".mica/folder-icons.toml",
        "[icons]\nlegacy = \"📦\"\n",
    );
    let server = TestServer::start(root);

    let groups = server.json("/api/inbox");
    let dates: Vec<&str> = groups
        .as_array()
        .unwrap()
        .iter()
        .map(|group| group["date"].as_str().unwrap())
        .collect();
    assert_eq!(dates, vec!["2026-12-26", "2026-12-25"]);
    assert_eq!(groups[1]["items"].as_array().unwrap().len(), 2);

    let (status, updated) = server.call("PUT", "/api/config", Some(json!({"timezone": "UTC"})));
    assert_eq!(status, 200, "{updated}");
    let groups = server.json("/api/inbox");
    let dates: Vec<&str> = groups
        .as_array()
        .unwrap()
        .iter()
        .map(|group| group["date"].as_str().unwrap())
        .collect();
    assert_eq!(dates, vec!["2026-12-25", "2026-12-24"]);

    let (status, icon) = server.call(
        "PUT",
        "/api/folders/icon",
        Some(json!({"path": "fresh", "icon": "⭐"})),
    );
    assert_eq!(status, 200, "{icon}");
    let icons = server.json("/api/folders/icons");
    assert_eq!(icons["fresh"], "⭐");
    assert_eq!(icons["legacy"], "📦");
    assert!(!root.join(".mica/folder-icons.toml").exists());
    let raw = fs::read_to_string(root.join(CONFIG_FILE_NAME)).unwrap();
    assert!(raw.contains("timezone = \"UTC\""), "{raw}");
    assert!(raw.contains("[folders]"), "{raw}");
    assert!(raw.contains("legacy = \"📦\""), "{raw}");
    assert!(raw.contains("fresh = \"⭐\""), "{raw}");
    let _: Value = icons;
}
