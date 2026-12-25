//! HTTP and remote-CLI coverage for interface-alignment batch B endpoints.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod common;

use std::fs;
use std::path::Path;
use std::process::{Command, Output};

use common::{TestServer, http_request_raw, stderr, stdout, write_file};
use serde_json::{Value, json};
use tempfile::TempDir;

fn multipart_two_files(boundary: &str) -> Vec<u8> {
    let mut body = Vec::new();
    for (name, content_type, bytes) in [
        ("one.png", "image/png", b"one".as_slice()),
        ("two.pdf", "application/pdf", b"two-pdf".as_slice()),
    ] {
        body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
        body.extend_from_slice(
            format!("Content-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n")
                .as_bytes(),
        );
        body.extend_from_slice(format!("Content-Type: {content_type}\r\n\r\n").as_bytes());
        body.extend_from_slice(bytes);
        body.extend_from_slice(b"\r\n");
    }
    body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    body
}

fn run_remote(url: &str, token: &str, args: &[&str]) -> Output {
    let mut command = Command::new(env!("CARGO_BIN_EXE_mica"));
    command
        .arg("--server")
        .arg(url)
        .args(args)
        .env_remove("MICA_SERVER")
        .env_remove("MICA_API_TOKEN")
        .env_remove("MICA_USERNAME")
        .env_remove("MICA_NICKNAME")
        .env_remove("MICA_PASSWORD")
        .env_remove("MICA_AUTH_USERNAME")
        .env_remove("MICA_AUTH_NICKNAME")
        .env_remove("MICA_AUTH_PASSWORD")
        .env("MICA_API_TOKEN", token);
    let output = command.output().unwrap();
    assert!(
        output.status.success(),
        "remote {args:?} failed: status={:?}\nstdout={}\nstderr={}",
        output.status.code(),
        stdout(&output),
        stderr(&output)
    );
    output
}

fn remote_json(url: &str, token: &str, args: &[&str]) -> Value {
    serde_json::from_str(&stdout(&run_remote(url, token, args))).unwrap()
}

#[test]
fn api_covers_new_switches_tags_rename_folders_tasks_and_templates() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(
        root,
        "target.md",
        "---\ntitle: Old\ntags: [project]\nupdated: 2024-01-01T00:00:00Z\n---\n\n# Old\n\n- [ ] task one\n",
    );
    write_file(
        root,
        "source.md",
        "---\ntitle: Source\ntags: [project/sub]\nupdated: 2025-01-01T00:00:00Z\n---\n\nSee Old and New here.\n",
    );
    write_file(root, "docs/a.md", "# A\n");
    write_file(root, "Inbox/todo.md", "# Todo\n");
    write_file(root, "archive/todo.md", "# Existing\n");
    let server = TestServer::start(root);

    let details = server.json("/api/tags/details");
    let parent = details
        .as_array()
        .unwrap()
        .iter()
        .find(|tag| tag["tag"] == "project")
        .unwrap();
    assert_eq!(parent["family_total"], 2);
    assert!(parent["last_used"].is_string());

    let (status, renamed) = server.post(
        "/api/rename-title",
        json!({"path": "target.md", "title": "New Title"}),
    );
    assert_eq!(status, 200, "{renamed}");
    assert_eq!(renamed["id"], "target.md");
    assert_eq!(renamed["title"], "New Title");
    assert!(root.join("target.md").is_file());

    // Path rename compatibility endpoint remains available.
    let (status, path_renamed) = server.post(
        "/api/rename",
        json!({"from": "source.md", "to": "source-renamed.md"}),
    );
    assert_eq!(status, 200, "{path_renamed}");
    assert!(root.join("source-renamed.md").is_file());

    let (status, moved) = server.post(
        "/api/move",
        json!({"from": "Inbox/todo.md", "to": "archive"}),
    );
    assert_eq!(status, 200, "{moved}");
    assert_eq!(moved["to"], "archive/todo-2.md");
    assert!(root.join("archive/todo-2.md").is_file());

    let (status, deleted) = server.call("DELETE", "/api/folders/docs", None);
    assert_eq!(status, 200, "{deleted}");
    assert_eq!(deleted["entry"]["original_path"], "docs");
    assert!(!root.join("docs").exists());
    let trash_id = deleted["entry"]["id"].as_str().unwrap().to_owned();
    let (status, purged) = server.call("DELETE", &format!("/api/trash/{trash_id}"), None);
    assert_eq!(status, 200, "{purged}");
    assert_eq!(purged["id"], trash_id);

    let tasks = server.json("/api/tasks");
    assert!(
        tasks
            .as_array()
            .unwrap()
            .iter()
            .any(|task| task["note_id"] == "target.md")
    );
    let (status, toggled) = server.post(
        "/api/tasks/toggle",
        json!({"note_id": "target.md", "index": 0, "checked": true}),
    );
    assert_eq!(status, 200, "{toggled}");
    assert_eq!(toggled["checked"], true);

    let (status, created) = server.post(
        "/api/templates/new",
        json!({"name": "meeting", "content": "# {{title}}\n", "description": "Team notes"}),
    );
    assert_eq!(status, 201, "{created}");
    assert_eq!(created["description"], "Team notes");
    assert_eq!(created["use_count"], 0);
    let (status, updated) = server.call(
        "PUT",
        "/api/templates/meeting",
        Some(json!({"content": "# Updated {{title}}\n", "description": "Updated notes"})),
    );
    assert_eq!(status, 200, "{updated}");
    assert_eq!(updated["description"], "Updated notes");
    let (status, copied) = server.post(
        "/api/templates/copy",
        json!({"from": "meeting", "name": "meeting-copy"}),
    );
    assert_eq!(status, 201, "{copied}");
    assert_eq!(copied["description"], "Updated notes");
    let (status, note) = server.post(
        "/api/notes",
        json!({"title": "Weekly", "template": "meeting"}),
    );
    assert_eq!(status, 201, "{note}");
    let listed = server.json("/api/templates");
    let meeting = listed
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["name"] == "meeting")
        .unwrap();
    assert_eq!(meeting["use_count"], 1);
    assert_eq!(meeting["description"], "Updated notes");

    let (status, config) = server.call(
        "PUT",
        "/api/config",
        Some(json!({"search": {"aliases": false, "tags": false}, "attachments": {"paste_image": false}})),
    );
    assert_eq!(status, 200, "{config}");
    assert_eq!(config["search"]["aliases"]["value"], false);
    assert_eq!(config["search"]["tags"]["value"], false);
    assert_eq!(config["attachments"]["paste_image"]["value"], false);
    let config = server.json("/api/config");
    assert_eq!(config["search"]["tags"]["value"], false);
}

#[test]
fn api_attachment_multipart_upload_metadata_and_orphan_cleanup() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "note.md", "# Note\n\n![[Assets/one.png]]\n");
    let server = TestServer::start(dir.path());
    let boundary = "----BatchBBoundary";
    let body = multipart_two_files(boundary);
    let header = format!("multipart/form-data; boundary={boundary}");
    let (status, _, response) = http_request_raw(
        server.port,
        "POST",
        "/api/attachments",
        Some(&header),
        &body,
    );
    assert_eq!(status, 201, "{}", String::from_utf8_lossy(&response));
    let uploaded: Value = serde_json::from_slice(&response).unwrap();
    assert_eq!(uploaded["path"], "Assets/one.png");
    assert_eq!(uploaded["files"].as_array().unwrap().len(), 2);
    assert_eq!(uploaded["files"][1]["path"], "Assets/two.pdf");

    let listed = server.json("/api/attachments");
    let items = listed.as_array().unwrap();
    let image = items
        .iter()
        .find(|item| item["path"] == "Assets/one.png")
        .unwrap();
    assert_eq!(image["kind"], "image");
    assert!(image["modified"].is_string());
    let pdf = items
        .iter()
        .find(|item| item["path"] == "Assets/two.pdf")
        .unwrap();
    assert_eq!(pdf["kind"], "document");
    assert_eq!(pdf["is_orphan"], true);

    let (status, cleanup) = server.call(
        "POST",
        "/api/attachments/cleanup-orphans?confirm=true",
        None,
    );
    assert_eq!(status, 200, "{cleanup}");
    assert_eq!(cleanup["removed_count"], 1);
    assert_eq!(cleanup["removed"], json!(["Assets/two.pdf"]));
    assert!(dir.path().join("Assets/one.png").is_file());
    assert!(!dir.path().join("Assets/two.pdf").exists());
}

#[test]
fn auth_env_accepts_design_names_and_legacy_aliases() {
    let dir = TempDir::new().unwrap();
    let server = TestServer::start_with_env(
        dir.path(),
        &[("MICA_USERNAME", "alice"), ("MICA_PASSWORD", "secret")],
    );
    let (status, body) = server.post(
        "/api/auth/login",
        json!({"username": "alice", "password": "secret"}),
    );
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["authenticated"], true);

    let legacy_dir = TempDir::new().unwrap();
    let legacy = TestServer::start_with_env(
        legacy_dir.path(),
        &[
            ("MICA_AUTH_USERNAME", "bob"),
            ("MICA_AUTH_PASSWORD", "legacy"),
        ],
    );
    let (status, body) = legacy.post(
        "/api/auth/login",
        json!({"username": "bob", "password": "legacy"}),
    );
    assert_eq!(status, 200, "{body}");
}

#[test]
fn remote_cli_parity_for_batch_b_commands() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(
        root,
        "target.md",
        "---\ntitle: Old\ntags: [project]\nupdated: 2024-01-01T00:00:00Z\n---\n\n# Old\n\n- [ ] task one\n",
    );
    write_file(
        root,
        "source.md",
        "---\ntitle: Source\ntags: [project/sub]\nupdated: 2025-01-01T00:00:00Z\n---\n\nSee Old and New here.\n",
    );
    write_file(root, "docs/a.md", "# A\n");
    let uploads = TempDir::new().unwrap();
    fs::write(uploads.path().join("one.png"), b"one").unwrap();
    fs::write(uploads.path().join("two.pdf"), b"two").unwrap();
    let server = TestServer::start_with_env(root, &[("MICA_API_TOKEN", "tok")]);
    let url = format!("http://127.0.0.1:{}", server.port);
    let token = "tok";

    let config = remote_json(&url, token, &["config", "get", "--json"]);
    assert_eq!(config["search"]["aliases"]["value"], true);
    let updated = remote_json(
        &url,
        token,
        &["config", "set", "search.tags=false", "--json"],
    );
    assert_eq!(updated["search"]["tags"]["value"], false);

    let tags = remote_json(&url, token, &["tags", "--details", "--json"]);
    let parent = tags
        .as_array()
        .unwrap()
        .iter()
        .find(|tag| tag["tag"] == "project")
        .unwrap();
    assert_eq!(parent["family_total"], 2);

    let renamed = remote_json(
        &url,
        token,
        &["rename", "target.md", "--title", "New", "--json"],
    );
    assert_eq!(renamed["title"], "New");
    assert_eq!(renamed["id"], "target.md");

    let deleted = remote_json(&url, token, &["folder", "delete", "docs", "--json"]);
    let trash_id = deleted["entry"]["id"].as_str().unwrap().to_owned();
    let purged = remote_json(&url, token, &["trash", "purge", &trash_id, "--json"]);
    assert_eq!(purged["id"], trash_id);

    let uploaded = remote_json(
        &url,
        token,
        &[
            "attachments",
            "upload",
            uploads.path().join("one.png").to_str().unwrap(),
            uploads.path().join("two.pdf").to_str().unwrap(),
            "--json",
        ],
    );
    assert_eq!(uploaded["files"].as_array().unwrap().len(), 2);
    let cleanup = remote_json(
        &url,
        token,
        &["attachments", "cleanup-orphans", "--confirm", "--json"],
    );
    assert_eq!(cleanup["removed_count"], 2);

    let captured = remote_json(&url, token, &["capture", "Remote thought", "--json"]);
    let inbox_id = captured["id"].as_str().unwrap().to_owned();
    let groups = remote_json(&url, token, &["inbox", "list", "--json"]);
    assert!(
        groups[0]["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["id"] == inbox_id)
    );
    let promoted = remote_json(
        &url,
        token,
        &["inbox", "promote", &inbox_id, "--folder", "notes", "--json"],
    );
    assert!(promoted["to"].as_str().unwrap().starts_with("notes/"));

    let mentions = remote_json(&url, token, &["mentions", "list", "target.md", "--json"]);
    let span = format!(
        "{}:{}",
        mentions[0]["span"]["start"].as_u64().unwrap(),
        mentions[0]["span"]["end"].as_u64().unwrap()
    );
    let linked = remote_json(
        &url,
        token,
        &[
            "mentions",
            "link",
            "target.md",
            "--source",
            "source.md",
            "--span",
            &span,
            "--json",
        ],
    );
    assert_eq!(linked["target_id"], "target.md");

    let tasks = remote_json(&url, token, &["tasks", "list", "--json"]);
    assert!(
        tasks
            .as_array()
            .unwrap()
            .iter()
            .any(|task| task["note_id"] == "target.md")
    );
    let toggled = remote_json(
        &url,
        token,
        &[
            "tasks",
            "toggle",
            "target.md",
            "0",
            "--checked",
            "true",
            "--json",
        ],
    );
    assert_eq!(toggled["checked"], true);

    let created = remote_json(
        &url,
        token,
        &[
            "template",
            "new",
            "meeting",
            "--content",
            "# {{title}}\n",
            "--description",
            "Remote template",
            "--json",
        ],
    );
    assert_eq!(created["description"], "Remote template");
    let edited = remote_json(
        &url,
        token,
        &[
            "template",
            "edit",
            "meeting",
            "--content",
            "# Edited\n",
            "--json",
        ],
    );
    assert_eq!(edited["content"], "# Edited\n");
    let copied = remote_json(
        &url,
        token,
        &["template", "copy", "meeting", "meeting-2", "--json"],
    );
    assert_eq!(copied["name"], "meeting-2");

    let status = remote_json(&url, token, &["history", "status", "--json"]);
    assert_eq!(status["enabled"], false);
    let initialized = remote_json(&url, token, &["history", "init", "--json"]);
    assert_eq!(initialized["enabled"], true);
    let commits = remote_json(&url, token, &["history", "list", "target.md", "--json"]);
    assert!(!commits.as_array().unwrap().is_empty());
    let rev = commits[0]["rev"].as_str().unwrap().to_owned();
    let shown = remote_json(
        &url,
        token,
        &["history", "show", "target.md", &rev, "--json"],
    );
    assert!(shown["content"].as_str().unwrap().contains("# Old"));
    let _ = Path::new(root);
}
