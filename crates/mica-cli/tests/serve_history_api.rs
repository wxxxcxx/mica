//! HTTP integration tests for the `mica serve` version history endpoints.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod common;

use std::fs;
use std::thread;
use std::time::{Duration, Instant};

use common::{TestServer, write_file};
use serde_json::json;
use tempfile::TempDir;

fn wait_for_auto_commit(server: &TestServer) {
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let status = server.json("/api/history/status");
        if status["last_auto_commit_at"].is_string() {
            return;
        }
        assert!(
            Instant::now() < deadline,
            "auto-commit did not run in time: {status}"
        );
        thread::sleep(Duration::from_millis(200));
    }
}

#[test]
fn history_endpoints_cover_init_auto_commit_log_rev_and_restore() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "note.md", "# Note\n\nversion one\n");
    let server = TestServer::start_with_args(dir.path(), &["--auto-commit-debounce", "1"]);

    let status = server.json("/api/history/status");
    assert_eq!(status["enabled"], false);
    assert_eq!(status["git_available"], true);
    assert_eq!(status["dirty_files"], 0);
    assert!(status.get("in_progress_op").is_none());
    assert!(status.get("last_auto_commit_at").is_none());
    assert!(status.get("last_push_error").is_none());

    let (code, missing) = server.get("/api/history/note/note.md");
    assert_eq!(code, 400, "{missing}");

    let (code, initialized) = server.post("/api/history/init", json!({}));
    assert_eq!(code, 201, "init: {initialized}");
    assert_eq!(initialized["enabled"], true);
    assert_eq!(initialized["dirty_files"], 0);
    assert!(dir.path().join(".git").is_dir());
    let gitignore = fs::read_to_string(dir.path().join(".gitignore")).unwrap();
    assert!(gitignore.contains("# mica managed start"));
    assert!(gitignore.contains(".mica/"));
    assert!(gitignore.contains("assets/"));

    let (code, again) = server.post("/api/history/init", json!({}));
    assert_eq!(code, 400, "second init: {again}");

    write_file(dir.path(), "note.md", "# Note\n\nversion two\n");
    wait_for_auto_commit(&server);

    let commits = server.json("/api/history/note/note.md");
    let list = commits.as_array().unwrap();
    assert!(list.len() >= 2, "commits: {commits}");
    assert_eq!(list[0]["author_name"], "mica");
    assert_eq!(list[0]["author_email"], "mica@localhost");
    assert!(list[0]["message"].as_str().unwrap().starts_with("mica: "));
    let latest_rev = list[0]["rev"].as_str().unwrap().to_owned();
    let first_rev = list.last().unwrap()["rev"].as_str().unwrap().to_owned();

    let limited = server.json("/api/history/note/note.md?limit=1");
    assert_eq!(limited.as_array().unwrap().len(), 1);
    assert_eq!(limited[0]["rev"], latest_rev);

    let (code, revision) = server.get(&format!("/api/history/rev/{first_rev}/note.md"));
    assert_eq!(code, 200, "rev: {revision}");
    assert_eq!(revision["path"], "note.md");
    assert_eq!(revision["rev"], first_rev);
    assert_eq!(revision["content"], "# Note\n\nversion one\n");

    let (code, bad_rev) = server.get("/api/history/rev/--all/note.md");
    assert_eq!(code, 400, "bad rev: {bad_rev}");

    let restore_path = format!("/api/history/restore/{first_rev}/note.md");
    let (code, rejected) = server.post(&restore_path, json!({"confirm": false}));
    assert_eq!(code, 400, "unconfirmed restore: {rejected}");
    assert_eq!(
        fs::read_to_string(dir.path().join("note.md")).unwrap(),
        "# Note\n\nversion two\n"
    );

    let (code, restored) = server.post(&restore_path, json!({"confirm": true}));
    assert_eq!(code, 200, "restore: {restored}");
    assert_eq!(restored["path"], "note.md");
    assert_eq!(restored["rev"], first_rev);
    assert_eq!(restored["restored"], true);
    assert_eq!(
        fs::read_to_string(dir.path().join("note.md")).unwrap(),
        "# Note\n\nversion one\n"
    );
    let detail = server.json("/api/note/note.md");
    assert_eq!(detail["content"], "# Note\n\nversion one\n");
}
