//! End-to-end CLI tests for `mica template` and template-backed note creation.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod common;

use std::fs;
use std::path::Path;
use std::process::{Command, Output};

use common::{TestServer, dir_str, mica, run, stderr, stdout, write_file};
use serde_json::Value;
use tempfile::TempDir;

fn read(root: &Path, rel: &str) -> String {
    fs::read_to_string(root.join(rel)).unwrap()
}

fn seed_vault(root: &Path) {
    write_file(
        root,
        ".mica/templates/daily.md",
        concat!(
            "---\n",
            "title_format: \"Daily {{date}}\"\n",
            "tags: [daily]\n",
            "---\n\n",
            "# {{title}}\n\n",
            "{{clipboard}}\n",
            "{{cursor}}Body\n",
        ),
    );
    write_file(
        root,
        "seed.md",
        "---\ntitle: Seed\ntags: [src]\ncreated: 2020-01-01T00:00:00Z\nupdated: 2020-01-02T00:00:00Z\n---\n\n# Seed\n",
    );
}

fn run_remote(args: &[&str], token: &str) -> Output {
    let mut command = Command::new(env!("CARGO_BIN_EXE_mica"));
    command
        .args(args)
        .env_remove("MICA_SERVER")
        .env("MICA_API_TOKEN", token);
    command.output().unwrap()
}

#[test]
fn template_list_show_save_local_human_and_json() {
    let dir = TempDir::new().unwrap();
    seed_vault(dir.path());

    let listed = run(&["template", "list", dir_str(&dir)]);
    assert_eq!(stdout(&listed).trim(), "daily");
    let listed_json = run(&["template", "list", dir_str(&dir), "--json"]);
    let items: Value = serde_json::from_str(&stdout(&listed_json)).unwrap();
    assert_eq!(items[0]["name"], "daily");
    assert_eq!(items[0]["path"], ".mica/templates/daily.md");
    assert_eq!(items[0]["title_format"], "Daily {{date}}");
    assert_eq!(items[0]["tags"], serde_json::json!(["daily"]));

    let shown = run(&["template", "show", "daily", dir_str(&dir)]);
    assert!(stdout(&shown).contains("# {{title}}"));
    let shown_json = run(&["template", "show", "daily", dir_str(&dir), "--json"]);
    let detail: Value = serde_json::from_str(&stdout(&shown_json)).unwrap();
    assert_eq!(detail["name"], "daily");
    assert!(detail["content"].as_str().unwrap().contains("{{cursor}}"));
    let missing = mica(&["template", "show", "missing", dir_str(&dir)]);
    assert_eq!(missing.status.code(), Some(3));
    assert!(stderr(&missing).contains("template not found"));

    let saved = run(&[
        "template",
        "save",
        "seed.md",
        "--name",
        "saved",
        dir_str(&dir),
        "--json",
    ]);
    let info: Value = serde_json::from_str(&stdout(&saved)).unwrap();
    assert_eq!(info["name"], "saved");
    assert_eq!(info["path"], ".mica/templates/saved.md");
    let raw = read(dir.path(), ".mica/templates/saved.md");
    assert!(!raw.contains("created"), "{raw}");
    assert!(!raw.contains("updated"), "{raw}");
    assert!(raw.contains("# Seed"), "{raw}");

    let saved_human = run(&[
        "template",
        "save",
        "seed.md",
        "--name",
        "saved-human",
        dir_str(&dir),
    ]);
    assert_eq!(stdout(&saved_human).trim(), "saved template saved-human");
    let duplicate = mica(&[
        "template",
        "save",
        "seed.md",
        "--name",
        "saved",
        dir_str(&dir),
    ]);
    assert_eq!(duplicate.status.code(), Some(4));
    assert!(stderr(&duplicate).contains("already exists"));
}

#[test]
fn create_alias_and_new_template_flags_work_locally() {
    let dir = TempDir::new().unwrap();
    seed_vault(dir.path());

    let created = run(&[
        "create",
        "--template",
        "daily",
        "Explicit",
        dir_str(&dir),
        "--clipboard",
        "clip text",
        "--json",
    ]);
    let summary: Value = serde_json::from_str(&stdout(&created)).unwrap();
    assert_eq!(summary["title"], "Explicit");
    assert_eq!(summary["id"], "explicit.md");
    assert!(summary["cursor_offset"].is_number(), "{summary}");
    let content = read(dir.path(), "explicit.md");
    assert!(content.contains("clip text"), "{content}");
    assert!(content.contains("# Explicit"), "{content}");
    assert!(!content.contains("title_format"), "{content}");

    let generated = run(&[
        "new",
        "",
        "--template",
        "daily",
        "--path",
        "generated.md",
        dir_str(&dir),
        "--json",
    ]);
    let generated_summary: Value = serde_json::from_str(&stdout(&generated)).unwrap();
    assert!(
        generated_summary["title"]
            .as_str()
            .unwrap()
            .starts_with("Daily "),
        "{generated_summary}"
    );
    let generated_content = read(dir.path(), "generated.md");
    assert!(
        generated_content.contains("# Daily "),
        "{generated_content}"
    );
}

#[test]
fn template_and_create_commands_work_in_remote_mode() {
    let dir = TempDir::new().unwrap();
    seed_vault(dir.path());
    let server = TestServer::start_with_env(dir.path(), &[("MICA_API_TOKEN", "tok")]);
    let url = format!("http://127.0.0.1:{}", server.port);

    let listed = run_remote(&["--server", &url, "template", "list", "--json"], "tok");
    assert!(listed.status.success(), "stderr: {}", stderr(&listed));
    let items: Value = serde_json::from_str(&stdout(&listed)).unwrap();
    assert_eq!(items[0]["name"], "daily");

    let shown = run_remote(
        &["--server", &url, "template", "show", "daily", "--json"],
        "tok",
    );
    assert!(shown.status.success(), "stderr: {}", stderr(&shown));
    let detail: Value = serde_json::from_str(&stdout(&shown)).unwrap();
    assert_eq!(detail["name"], "daily");
    assert!(detail["content"].as_str().unwrap().contains("# {{title}}"));

    let saved = run_remote(
        &[
            "--server",
            &url,
            "template",
            "save",
            "seed.md",
            "--name",
            "remote-saved",
            "--json",
        ],
        "tok",
    );
    assert!(saved.status.success(), "stderr: {}", stderr(&saved));
    let info: Value = serde_json::from_str(&stdout(&saved)).unwrap();
    assert_eq!(info["path"], ".mica/templates/remote-saved.md");
    assert!(dir.path().join(".mica/templates/remote-saved.md").is_file());

    let created = run_remote(
        &[
            "--server",
            &url,
            "create",
            "--template",
            "daily",
            "Remote Note",
            "--clipboard",
            "remote clip",
            "--json",
        ],
        "tok",
    );
    assert!(created.status.success(), "stderr: {}", stderr(&created));
    let created_json: Value = serde_json::from_str(&stdout(&created)).unwrap();
    assert_eq!(created_json["title"], "Remote Note");
    let path = created_json["id"].as_str().unwrap().to_owned();
    assert!(created_json["cursor_offset"].is_number(), "{created_json}");
    let content = read(dir.path(), &path);
    assert!(content.contains("remote clip"), "{content}");
}

#[test]
fn template_delete_cli_and_remote_moves_to_trash() {
    let dir = TempDir::new().unwrap();
    seed_vault(dir.path());
    let deleted = run(&["template", "delete", "daily.md", dir_str(&dir), "--json"]);
    let report: Value = serde_json::from_str(&stdout(&deleted)).unwrap();
    assert_eq!(report["entry"]["original_path"], ".mica/templates/daily.md");
    let listed = run(&["template", "list", dir_str(&dir)]);
    assert!(!stdout(&listed).contains("daily"));
    let trash = run(&["trash", "list", dir_str(&dir), "--json"]);
    let entries: Value = serde_json::from_str(&stdout(&trash)).unwrap();
    assert!(
        entries
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["original_path"] == ".mica/templates/daily.md"),
        "trash: {entries}"
    );

    seed_vault(dir.path());
    let server = TestServer::start_with_env(dir.path(), &[("MICA_API_TOKEN", "tok")]);
    let url = format!("http://127.0.0.1:{}", server.port);
    let deleted = run_remote(
        &["--server", &url, "template", "delete", "daily", "--json"],
        "tok",
    );
    assert!(deleted.status.success(), "stderr: {}", stderr(&deleted));
    let report: Value = serde_json::from_str(&stdout(&deleted)).unwrap();
    assert_eq!(report["entry"]["original_path"], ".mica/templates/daily.md");
}

#[test]
fn cli_new_template_flags_tz_locale_date_and_updated() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        ".mica/templates/dated.md",
        "---\ntitle_format: \"{{date}}\"\n---\n# {{title}}\n\n{{folder}} {{date}} {{weekday}}\n",
    );
    let created = run(&[
        "new",
        "",
        "--template",
        "dated",
        "--path",
        "notes/entry.md",
        "--date",
        "2020-01-01",
        "--tz",
        "+08:00",
        "--locale",
        "zh",
        dir_str(&dir),
    ]);
    assert!(created.status.success());
    let content = read(dir.path(), "notes/entry.md");
    assert!(content.contains("notes 2020-01-01 星期三"), "{content}");
    assert!(content.contains("created: 2020-01-01"), "{content}");
    assert!(content.contains("updated: 2020-01-01"), "{content}");
}

#[test]
fn new_without_title_uses_template_title_format() {
    let dir = TempDir::new().unwrap();
    seed_vault(dir.path());
    let created = run(&[
        "new",
        "--template",
        "daily",
        "--path",
        "no-title.md",
        dir_str(&dir),
        "--json",
    ]);
    let summary: Value = serde_json::from_str(&stdout(&created)).unwrap();
    assert_eq!(summary["id"], "no-title.md");
    assert!(
        summary["title"].as_str().unwrap().starts_with("Daily "),
        "{summary}"
    );
    let content = read(dir.path(), "no-title.md");
    assert!(content.contains("# Daily "), "{content}");
}
