//! HTTP integration tests for the `mica serve` inbox endpoints.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod common;

use common::{TestServer, write_file};
use serde_json::json;
use tempfile::TempDir;

#[test]
fn capture_list_and_promote_flow() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "inbox/2020-01-01-0000.md",
        "---\ntitle: Old\ncreated: 2020-01-01T00:00:00Z\n---\n\n# Old\n",
    );
    let server = TestServer::start(dir.path());

    let (status, item) = server.post("/api/inbox", json!({"text": "Hello inbox"}));
    assert_eq!(status, 201, "capture: {item}");
    let id = item["id"].as_str().unwrap().to_owned();
    assert_eq!(item["path"], format!("inbox/{id}.md"));
    assert_eq!(item["title"], "Hello inbox");
    assert!(item["created"].as_str().unwrap().ends_with('Z'));
    assert!(dir.path().join(format!("inbox/{id}.md")).is_file());

    let (status, bad) = server.post("/api/inbox", json!({"text": "   "}));
    assert_eq!(status, 400, "empty text: {bad}");
    let (status, _) = server.post("/api/inbox", json!({"text": "x", "extra": 1}));
    assert_eq!(status, 400);

    let groups = server.json("/api/inbox");
    let groups = groups.as_array().unwrap();
    assert_eq!(groups.len(), 2, "{groups:?}");
    assert_eq!(groups[0]["items"][0]["id"], id);
    assert_eq!(groups[0]["items"][0]["path"], format!("inbox/{id}.md"));
    assert_eq!(groups[1]["date"], "2020-01-01");

    let (status, promoted) = server.call("POST", &format!("/api/inbox/{id}/promote"), None);
    assert_eq!(status, 200, "promote empty body: {promoted}");
    assert_eq!(promoted["from"], format!("inbox/{id}.md"));
    assert_eq!(promoted["to"], format!("{id}.md"));
    assert_eq!(promoted["registered_alias"], id);
    assert!(dir.path().join(format!("{id}.md")).is_file());
    assert!(!dir.path().join(format!("inbox/{id}.md")).exists());
    let content = std::fs::read_to_string(dir.path().join(format!("{id}.md"))).unwrap();
    assert!(content.contains("aliases:"), "{content}");

    let (status, second) = server.post("/api/inbox", json!({"text": "Promote me"}));
    assert_eq!(status, 201, "second capture: {second}");
    let second_id = second["id"].as_str().unwrap().to_owned();
    let (status, moved) = server.post(
        &format!("/api/inbox/{second_id}/promote"),
        json!({"folder": "notes", "title": "Promoted Title"}),
    );
    assert_eq!(status, 200, "promote with body: {moved}");
    assert_eq!(moved["to"], format!("notes/{second_id}.md"));
    let content =
        std::fs::read_to_string(dir.path().join(format!("notes/{second_id}.md"))).unwrap();
    assert!(content.contains("title: Promoted Title"), "{content}");
    assert!(content.contains("aliases:"), "{content}");

    let (status, _) = server.call("POST", "/api/inbox/2099-01-01-0000/promote", None);
    assert_eq!(status, 404);
    let (status, _) = server.post("/api/inbox/2099-01-01-0000/promote", json!({"folder": 1}));
    assert_eq!(status, 400);

    let (status, third) = server.post("/api/inbox", json!({"text": "Conflict"}));
    assert_eq!(status, 201, "third capture: {third}");
    let third_id = third["id"].as_str().unwrap().to_owned();
    write_file(dir.path(), &format!("{third_id}.md"), "# Blocking\n");
    let (status, conflict) = server.call("POST", &format!("/api/inbox/{third_id}/promote"), None);
    assert_eq!(status, 409, "conflict: {conflict}");
}
