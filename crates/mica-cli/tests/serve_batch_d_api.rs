//! HTTP and remote-CLI coverage for Batch D1 endpoints.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod common;

use std::fs;
use std::process::Command;

use common::{TestServer, stderr, stdout, write_file};
use serde_json::{Value, json};
use tempfile::TempDir;

fn run_remote(url: &str, token: &str, args: &[&str]) -> std::process::Output {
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

#[test]
fn api_favorites_duplicates_activity_and_folder_icons() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(
        root,
        "note.md",
        "---\ntitle: Note\naliases: [old]\ntags: [keep]\n---\n\n# Note\n\nBody.\n",
    );
    fs::create_dir_all(root.join("notes/sub")).unwrap();
    let server = TestServer::start(root);

    let (status, favorite) = server.post("/api/notes/note.md/favorite", json!({"favorite": true}));
    assert_eq!(status, 200, "{favorite}");
    assert_eq!(favorite["favorite"], true);
    let listed = server.json("/api/notes?favorite=true");
    assert_eq!(listed.as_array().unwrap().len(), 1, "{listed}");
    assert_eq!(listed[0]["favorite"], true);
    assert!(
        fs::read_to_string(root.join("note.md"))
            .unwrap()
            .contains("favorite: true")
    );
    let (status, cleared) = server.post("/api/notes/note.md/favorite", json!({"favorite": false}));
    assert_eq!(status, 200, "{cleared}");
    assert_eq!(cleared["favorite"], false);
    assert!(
        server
            .json("/api/notes?favorite=true")
            .as_array()
            .unwrap()
            .is_empty()
    );

    let (status, duplicated) = server.post("/api/notes/note.md/duplicate", json!({"locale": "zh"}));
    assert_eq!(status, 200, "{duplicated}");
    assert_eq!(duplicated["path"], "note-copy.md");
    assert_eq!(duplicated["title"], "Note 副本");
    assert_eq!(duplicated["aliases"], json!([]));
    assert_eq!(duplicated["tags"], json!(["keep"]));
    let (status, duplicated2) = server.call("POST", "/api/notes/note.md/duplicate", None);
    assert_eq!(status, 200, "{duplicated2}");
    assert_eq!(duplicated2["path"], "note-copy-2.md");
    let (status, _) = server.post("/api/notes/note.md/duplicate", json!({"locale": "fr"}));
    assert_eq!(status, 400);
    let (status, _) = server.post("/api/notes/missing.md/favorite", json!({"favorite": true}));
    assert_eq!(status, 404);

    let (status, icon) = server.call(
        "PUT",
        "/api/folders/icon",
        Some(json!({"path": "notes", "icon": "🚀"})),
    );
    assert_eq!(status, 200, "{icon}");
    assert_eq!(icon["path"], "notes");
    assert_eq!(icon["icon"], "🚀");
    let icons = server.json("/api/folders/icons");
    assert_eq!(icons["notes"], "🚀");
    let tree = server.json("/api/folders/tree");
    assert!(
        tree.as_array()
            .unwrap()
            .iter()
            .any(|item| item["path"] == "notes" && item["icon"] == "🚀")
    );
    let with_icons = server.json("/api/folders?icons=true");
    assert!(
        with_icons
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["path"] == "notes/sub")
    );
    let plain = server.json("/api/folders");
    assert!(
        plain
            .as_array()
            .unwrap()
            .iter()
            .all(|item| item.is_string())
    );

    let (status, moved) = server.post("/api/move", json!({"from": "notes", "to": "renamed"}));
    assert_eq!(status, 200, "{moved}");
    let icons = server.json("/api/folders/icons");
    assert_eq!(icons["renamed"], "🚀");
    assert!(icons.get("notes").is_none());
    let (status, deleted) = server.call("DELETE", "/api/folders/renamed", None);
    assert_eq!(status, 200, "{deleted}");
    assert!(
        server
            .json("/api/folders/icons")
            .as_object()
            .unwrap()
            .is_empty()
    );

    let activity = server.json("/api/activity?limit=5");
    let events = activity.as_array().unwrap();
    assert!(!events.is_empty());
    assert!(events.len() <= 5);
    assert!(
        events
            .iter()
            .all(|event| event.get("kind").is_some() && event.get("note_id").is_some())
    );
    assert!(events.iter().all(|event| event.get("author").is_none()));
}

#[test]
fn api_inbox_archive_round_trip_and_audit_repair() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(
        root,
        "source.md",
        "# Source\n\n[[missing|Alias]]\n![pic](assets/gone.png)\n[[dup]]\n",
    );
    write_file(root, "x/dup.md", "# X\n");
    write_file(root, "y/dup.md", "# Y\n");
    write_file(root, "lonely.md", "# Lonely\n\nNo links.\n");
    let server = TestServer::start(root);

    let (status, captured) = server.post("/api/inbox", json!({"text": "Quick capture"}));
    assert_eq!(status, 201, "{captured}");
    let id = captured["id"].as_str().unwrap().to_owned();
    let active = server.json("/api/inbox");
    assert_eq!(active.as_array().unwrap().len(), 1);
    let (status, archived) = server.call("POST", &format!("/api/inbox/{id}/archive"), None);
    assert_eq!(status, 200, "{archived}");
    assert_eq!(archived["to"], format!("inbox/archive/{id}.md"));
    assert!(server.json("/api/inbox").as_array().unwrap().is_empty());
    let archived_list = server.json("/api/inbox?archived=true");
    assert_eq!(archived_list[0]["items"][0]["id"], id);
    assert!(server.json("/api/trash").as_array().unwrap().is_empty());
    let (status, back) = server.call("POST", &format!("/api/inbox/{id}/unarchive"), None);
    assert_eq!(status, 200, "{back}");
    assert_eq!(back["to"], format!("inbox/{id}.md"));
    assert_eq!(server.json("/api/inbox").as_array().unwrap().len(), 1);

    let audit = server.json("/api/audit");
    let broken = audit["broken_links"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["raw_target"] == "missing")
        .unwrap()
        .clone();
    let missing = audit["missing_assets"][0].clone();
    let ambiguous = audit["ambiguous_links"][0].clone();
    let orphan = audit["orphan_issues"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["note_id"] == "lonely.md")
        .unwrap()
        .clone();
    assert!(
        broken["id"]
            .as_str()
            .is_some_and(|id| id.contains("source.md"))
    );

    let (status, repaired) = server.post(
        "/api/audit/repair",
        json!({"issue_id": broken["id"], "action": "remove-link"}),
    );
    assert_eq!(status, 200, "{repaired}");
    let (status, repaired) = server.post(
        "/api/audit/repair",
        json!({"issue_id": missing["id"], "action": "remove-reference"}),
    );
    assert_eq!(status, 200, "{repaired}");
    let (status, repaired) = server.post(
        "/api/audit/repair",
        json!({"issue_id": ambiguous["id"], "action": "full-path"}),
    );
    assert_eq!(status, 200, "{repaired}");
    let (status, repaired) = server.post(
        "/api/audit/repair",
        json!({"issue_id": orphan["id"], "action": "dismiss"}),
    );
    assert_eq!(status, 200, "{repaired}");
    let audit = server.json("/api/audit");
    assert!(
        audit["broken_links"].as_array().unwrap().is_empty(),
        "{audit}"
    );
    assert!(
        audit["missing_assets"].as_array().unwrap().is_empty(),
        "{audit}"
    );
    assert!(
        audit["ambiguous_links"].as_array().unwrap().is_empty(),
        "{audit}"
    );
    assert!(
        audit["orphan_notes"]
            .as_array()
            .unwrap()
            .iter()
            .all(|item| item != "lonely.md"),
        "{audit}"
    );

    // Revalidated stale issue fails.
    let (status, _) = server.post(
        "/api/audit/repair",
        json!({"issue_id": broken["id"], "action": "remove-link"}),
    );
    assert_eq!(status, 400);

    // CAS conflict on expected_hash.
    write_file(root, "cas.md", "# CAS\n\n[[ghost]]\n");
    let _ = server.call("POST", "/api/reindex", None);
    let audit = server.json("/api/audit");
    let ghost = audit["broken_links"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["raw_target"] == "ghost")
        .unwrap()
        .clone();
    let (status, conflict) = server.post(
        "/api/audit/repair",
        json!({"issue_id": ghost["id"], "action": "remove-link", "expected_hash": "deadbeef"}),
    );
    assert_eq!(status, 409, "{conflict}");
}

#[test]
fn remote_cli_supports_batch_d_commands() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "note.md", "# Note\n\n[[ghost]]\n");
    fs::create_dir_all(root.join("notes")).unwrap();
    let server = TestServer::start_with_env(root, &[("MICA_API_TOKEN", "tok")]);
    let url = format!("http://127.0.0.1:{}", server.port);
    let token = "tok";
    let parse =
        |output: &std::process::Output| -> Value { serde_json::from_str(&stdout(output)).unwrap() };

    let favorite = parse(&run_remote(&url, token, &["favorite", "note.md", "--json"]));
    assert_eq!(favorite["favorite"], true);
    let listed = parse(&run_remote(&url, token, &["list", "--favorite", "--json"]));
    assert_eq!(listed.as_array().unwrap().len(), 1);
    let duplicate = parse(&run_remote(
        &url,
        token,
        &["duplicate", "note.md", "--locale", "en", "--json"],
    ));
    assert_eq!(duplicate["id"], "note-copy.md");
    assert_eq!(duplicate["title"], "Note copy");
    let activity = parse(&run_remote(
        &url,
        token,
        &["activity", "--limit", "3", "--json"],
    ));
    assert!(activity.as_array().unwrap().len() <= 3);
    let icon = parse(&run_remote(
        &url,
        token,
        &["folder", "icon", "notes", "🚀", "--json"],
    ));
    assert_eq!(icon["icon"], "🚀");
    let cleared = parse(&run_remote(
        &url,
        token,
        &["folder", "icon", "notes", "--clear", "--json"],
    ));
    assert!(cleared.get("icon").is_none());
    let captured = parse(&run_remote(
        &url,
        token,
        &["capture", "Remote quick", "--json"],
    ));
    let inbox_id = captured["id"].as_str().unwrap().to_owned();
    let archived = parse(&run_remote(
        &url,
        token,
        &["inbox", "archive", &inbox_id, "--json"],
    ));
    assert_eq!(archived["to"], format!("inbox/archive/{inbox_id}.md"));
    let archived_list = parse(&run_remote(
        &url,
        token,
        &["inbox", "list", "--archived", "--json"],
    ));
    assert_eq!(archived_list[0]["items"][0]["id"], inbox_id);
    let unarchived = parse(&run_remote(
        &url,
        token,
        &["inbox", "unarchive", &inbox_id, "--json"],
    ));
    assert_eq!(unarchived["to"], format!("inbox/{inbox_id}.md"));
    let audit = parse(&run_remote(&url, token, &["audit", "--json"]));
    let issue = audit["broken_links"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["raw_target"] == "ghost" && item["source_id"] == "note.md")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let repaired = parse(&run_remote(
        &url,
        token,
        &[
            "audit",
            "repair",
            &issue,
            "--action",
            "remove-link",
            "--json",
        ],
    ));
    assert_eq!(repaired["changed"], true);
    let after = parse(&run_remote(&url, token, &["audit", "--json"]));
    assert!(
        after["broken_links"]
            .as_array()
            .unwrap()
            .iter()
            .all(|item| item["source_id"] != "note.md")
    );
}
