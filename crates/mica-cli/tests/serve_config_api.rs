//! HTTP integration tests for `GET /api/config` and `PUT /api/config`.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod common;

use std::fs;

use common::{TestServer, dir_str, mica_with_env, stderr, stdout, write_file};
use mica_core::CONFIG_FILE_NAME;
use serde_json::{Value, json};
use tempfile::TempDir;

fn put(server: &TestServer, body: Value) -> (u16, Value) {
    server.call("PUT", "/api/config", Some(body))
}

#[test]
fn get_config_returns_defaults_with_sources() {
    let dir = TempDir::new().unwrap();
    let server = TestServer::start(dir.path());
    let config = server.json("/api/config");
    assert_eq!(config["frontmatter_format"]["value"], "yaml");
    assert_eq!(config["frontmatter_format"]["source"], "default");
    assert_eq!(config["ignore"]["value"], json!([]));
    assert_eq!(config["ignore"]["source"], "default");
    assert_eq!(config["search"]["tokenizer"]["value"], "cjk_bigram");
    assert_eq!(config["search"]["tokenizer"]["source"], "default");
    assert_eq!(config["naming"]["template"]["value"], "{{slug}}");
    assert_eq!(config["naming"]["template"]["source"], "default");
    assert_eq!(config["attachments"]["directory"]["value"], "Assets");
    assert_eq!(config["attachments"]["directory"]["source"], "default");
    assert!(config["attachments"]["directory"].get("env_var").is_none());
}

#[test]
fn put_config_writes_only_diff_and_reloads_live_vault() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "seed.md", "# Seed\n\n#alpha\n");
    let server = TestServer::start(dir.path());

    let (status, body) = put(
        &server,
        json!({
            "attachments": {"directory": "files"},
            "search": {"tokenizer": "trigram"}
        }),
    );
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["attachments"]["directory"]["value"], "files");
    assert_eq!(body["attachments"]["directory"]["source"], "file");
    assert_eq!(body["search"]["tokenizer"]["value"], "trigram");
    assert_eq!(body["search"]["tokenizer"]["source"], "file");
    assert_eq!(body["naming"]["template"]["source"], "default");

    let raw = fs::read_to_string(dir.path().join(CONFIG_FILE_NAME)).unwrap();
    assert!(raw.contains("[attachments]"));
    assert!(raw.contains("directory = \"files\""));
    assert!(raw.contains("[search]"));
    assert!(raw.contains("tokenizer = \"trigram\""));
    assert!(!raw.contains("naming"));
    assert!(!raw.contains("frontmatter_format"));
    assert!(!raw.contains("ignore"));

    let reloaded = server.json("/api/config");
    assert_eq!(reloaded["attachments"]["directory"]["value"], "files");
    assert_eq!(reloaded["attachments"]["directory"]["source"], "file");
    // Live index stays healthy after the atomic reload.
    let index = server.json("/api/index");
    assert_eq!(index["note_count"], 1);
    assert_eq!(index["needs_rebuild"], false);

    // Restoring a default removes that key from disk.
    let (status, body) = put(&server, json!({"attachments": {"directory": "Assets"}}));
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["attachments"]["directory"]["value"], "Assets");
    assert_eq!(body["attachments"]["directory"]["source"], "default");
    let raw = fs::read_to_string(dir.path().join(CONFIG_FILE_NAME)).unwrap();
    assert!(!raw.contains("[attachments]"));
    assert!(raw.contains("[search]"));

    let (status, _) = put(&server, json!({"search": {"tokenizer": "cjk_bigram"}}));
    assert_eq!(status, 200);
    assert!(!dir.path().join(CONFIG_FILE_NAME).exists());
}

#[test]
fn put_config_rejects_unknown_fields_and_invalid_values() {
    let dir = TempDir::new().unwrap();
    let server = TestServer::start(dir.path());

    let (status, _) = put(&server, json!({"auth": {"token": "x"}}));
    assert_eq!(status, 400);
    let (status, _) = put(&server, json!({"attachments": {"directory": "../escape"}}));
    assert_eq!(status, 400);
    let (status, _) = put(&server, json!({"attachments": {"directory": "/abs/path"}}));
    assert_eq!(status, 400);
    let (status, _) = put(&server, json!({"frontmatter_format": "xml"}));
    assert_eq!(status, 400);
    let (status, _) = put(&server, json!({"search": {"tokenizer": "bogus"}}));
    assert_eq!(status, 400);
    assert!(!dir.path().join(CONFIG_FILE_NAME).exists());
}

#[test]
fn env_override_reports_source_and_conflicts_on_put() {
    let dir = TempDir::new().unwrap();
    let server = TestServer::start_with_env(dir.path(), &[("MICA_SEARCH_TOKENIZER", "trigram")]);

    let config = server.json("/api/config");
    assert_eq!(config["search"]["tokenizer"]["value"], "trigram");
    assert_eq!(config["search"]["tokenizer"]["source"], "env");
    assert_eq!(
        config["search"]["tokenizer"]["env_var"],
        "MICA_SEARCH_TOKENIZER"
    );

    let (status, body) = put(&server, json!({"search": {"tokenizer": "unicode61"}}));
    assert_eq!(status, 409, "{body}");
    let message = body.as_str().unwrap_or_default();
    assert!(message.contains("MICA_SEARCH_TOKENIZER"), "{message}");
    assert!(!dir.path().join(CONFIG_FILE_NAME).exists());

    let (status, body) = put(&server, json!({"attachments": {"directory": "files"}}));
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["attachments"]["directory"]["value"], "files");
    assert_eq!(body["attachments"]["directory"]["source"], "file");
    assert_eq!(body["search"]["tokenizer"]["source"], "env");
}

#[test]
fn cli_and_serve_resolve_same_env_overrides_and_clean_remote() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "seed.md", "# Seed\n");
    let envs = [
        ("MICA_TIMEZONE", "UTC"),
        ("MICA_LOCALE", "en"),
        ("MICA_ATTACHMENTS_DIR", "env-assets/"),
        ("MICA_INBOX_DIRECTORY", "env-inbox"),
        ("MICA_HISTORY_AUTO_COMMIT", "false"),
        ("MICA_HISTORY_REMOTE", "https://example.com/repo.git"),
    ];
    let server = TestServer::start_with_env(dir.path(), &envs);
    let api = server.json("/api/config");
    let output = mica_with_env(&["config", "get", dir_str(&dir), "--json"], &envs);
    assert!(
        output.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let cli: Value = serde_json::from_str(&stdout(&output)).unwrap();
    assert_eq!(api, cli);
    assert_eq!(api["timezone"]["value"], "UTC");
    assert_eq!(api["timezone"]["source"], "env");
    assert_eq!(api["locale"]["value"], "en");
    assert_eq!(api["attachments"]["directory"]["value"], "env-assets");
    assert_eq!(api["templates"]["directory"]["value"], ".mica/templates");
    assert_eq!(api["inbox"]["directory"]["value"], "env-inbox");
    assert_eq!(api["history"]["auto_commit"]["value"], false);
    assert_eq!(
        api["history"]["remote"]["value"],
        "https://example.com/repo.git"
    );
}

#[test]
fn cli_rejects_embedded_history_remote_credentials_without_leaking_secret() {
    let dir = TempDir::new().unwrap();
    for remote in [
        "https://user:s3cr3tpass@example.com/repo.git",
        "https://ghp_SECRETTOKEN@example.com/repo.git",
        "https://example.com/repo.git?token=QUERYSECRET",
    ] {
        let output = mica_with_env(
            &["config", "get", dir_str(&dir), "--json"],
            &[("MICA_HISTORY_REMOTE", remote)],
        );
        assert!(!output.status.success());
        let combined = format!("{}{}", stdout(&output), stderr(&output));
        assert!(combined.contains("git credentials"), "{combined}");
        assert!(!combined.contains("s3cr3tpass"), "{combined}");
        assert!(!combined.contains("ghp_SECRETTOKEN"), "{combined}");
        assert!(!combined.contains("QUERYSECRET"), "{combined}");
    }
}
