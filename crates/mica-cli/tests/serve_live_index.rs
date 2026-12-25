//! Integration tests for the live index behind `mica serve` and `mica reindex`.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod common;

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use common::{TestServer, http_get, http_request, mica_with_env, stdout, write_file};
use serde_json::Value;
use tempfile::TempDir;

const LIVE_DEADLINE: Duration = Duration::from_secs(1);

fn wait_within(server: &TestServer, path: &str, check: impl Fn(&Value) -> bool) -> Duration {
    let started = Instant::now();
    loop {
        let value = server.json(path);
        if check(&value) {
            let elapsed = started.elapsed();
            assert!(
                elapsed <= LIVE_DEADLINE,
                "{path} took {elapsed:?} to reflect change"
            );
            return elapsed;
        }
        assert!(
            started.elapsed() <= LIVE_DEADLINE,
            "condition not met for {path} within {LIVE_DEADLINE:?}: {value}"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn md_snapshot(root: &Path) -> BTreeMap<String, String> {
    let mut snapshot = BTreeMap::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for entry in fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                stack.push(path);
            } else if path.extension().is_some_and(|ext| ext == "md") {
                let rel = path
                    .strip_prefix(root)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/");
                snapshot.insert(rel, fs::read_to_string(&path).unwrap());
            }
        }
    }
    snapshot
}

fn has_note(value: &Value, path: &str) -> bool {
    value
        .as_array()
        .is_some_and(|notes| notes.iter().any(|note| note["path"].as_str() == Some(path)))
}

#[test]
fn external_edit_add_rename_and_delete_reflect_within_one_second() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "seed.md", "# Seed\n\nOriginal alpha body.\n");
    write_file(root, "other.md", "# Other\n\nLinks to [[seed]].\n");
    let server = TestServer::start(root);
    assert_eq!(server.json("/api/notes").as_array().unwrap().len(), 2);

    // External edit.
    write_file(
        root,
        "seed.md",
        "# Seed Updated\n\nChanged with unique zebra token.\n",
    );
    wait_within(&server, "/api/search?q=zebra", |hits| {
        hits.as_array()
            .is_some_and(|hits| hits.len() == 1 && hits[0]["path"].as_str() == Some("seed.md"))
    });
    let detail = server.json("/api/note/seed.md");
    assert_eq!(detail["title"], "Seed Updated");

    // External add.
    write_file(
        root,
        "fresh.md",
        "# Fresh Note\n\nUnique okapi token here.\n\n#live\n",
    );
    wait_within(&server, "/api/notes", |notes| has_note(notes, "fresh.md"));
    wait_within(&server, "/api/search?q=okapi", |hits| {
        hits.as_array()
            .is_some_and(|hits| hits.len() == 1 && hits[0]["path"].as_str() == Some("fresh.md"))
    });
    wait_within(&server, "/api/tags", |tags| tags["live"] == 1);

    // External rename (delete + create): memory updates, links become broken.
    fs::rename(root.join("seed.md"), root.join("renamed.md")).unwrap();
    wait_within(&server, "/api/notes", |notes| {
        has_note(notes, "renamed.md") && !has_note(notes, "seed.md")
    });
    let (status, _) = server.get("/api/note/seed.md");
    assert_eq!(status, 404);
    assert_eq!(server.json("/api/note/renamed.md")["title"], "Seed Updated");
    wait_within(&server, "/api/audit", |report| {
        report["broken_links"].as_array().is_some_and(|links| {
            links
                .iter()
                .any(|link| link["source_id"] == "other.md" && link["raw_target"] == "seed")
        })
    });

    // External delete.
    fs::remove_file(root.join("fresh.md")).unwrap();
    wait_within(&server, "/api/notes", |notes| !has_note(notes, "fresh.md"));
    wait_within(&server, "/api/audit", |report| {
        report["summary"]["total_notes"] == 2
    });
    let hits = server.json("/api/search?q=okapi");
    assert!(hits.as_array().unwrap().is_empty());

    // The watcher is strictly read-only: no markdown file was rewritten.
    let snapshot = md_snapshot(root);
    assert_eq!(
        snapshot.get("other.md").unwrap(),
        "# Other\n\nLinks to [[seed]].\n"
    );
    assert_eq!(
        snapshot.get("renamed.md").unwrap(),
        "# Seed Updated\n\nChanged with unique zebra token.\n"
    );
    assert_eq!(snapshot.len(), 2);
    assert!(!root.join(".mica/index.db").exists());
}

#[test]
fn reindex_endpoint_returns_sync_report_and_updates_memory() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "seed.md", "# Seed\n");
    let server = TestServer::start(root);

    write_file(root, "direct.md", "# Direct\n\nUnique quokka token.\n");
    let (status, report) = server.post("/api/reindex", serde_json::json!({}));
    assert_eq!(status, 200, "reindex report: {report}");
    assert_eq!(report["rebuilt"], true);
    assert_eq!(report["links_recomputed"], true);
    assert_eq!(report["added"], 2);
    assert_eq!(report["updated"], 0);
    assert_eq!(report["removed"], 0);
    assert!(report["duration_ms"].is_u64());

    let detail = server.json("/api/note/direct.md");
    assert_eq!(detail["title"], "Direct");
    let hits = server.json("/api/search?q=quokka");
    assert_eq!(hits.as_array().unwrap()[0]["path"], "direct.md");
}

#[test]
fn cli_reindex_command_triggers_server_rebuild() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "one.md", "# One\n");
    write_file(root, "two.md", "# Two\n");
    let server = TestServer::start_with_env(root, &[("MICA_API_TOKEN", "tok")]);
    let url = format!("http://127.0.0.1:{}", server.port);
    let envs = [("MICA_API_TOKEN", "tok")];

    let output = mica_with_env(&["reindex", "--server", &url], &envs);
    assert!(
        output.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let text = stdout(&output);
    assert!(text.contains("rebuilt=true"), "stdout: {text}");
    assert!(text.contains("added=2"), "stdout: {text}");

    let json_output = mica_with_env(&["reindex", "--server", &url, "--json"], &envs);
    let report: Value = serde_json::from_str(&stdout(&json_output)).unwrap();
    assert_eq!(report["rebuilt"], true);
    assert_eq!(report["added"], 2);
    assert_eq!(report["links_recomputed"], true);
}

#[test]
fn cli_reindex_follows_server_env_and_local_precedence() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "one.md", "# One\n");
    let server = TestServer::start_with_env(root, &[("MICA_API_TOKEN", "tok")]);
    let url = format!("http://127.0.0.1:{}", server.port);

    let local = mica_with_env(&["reindex", root.to_str().unwrap(), "--json"], &[]);
    assert!(
        local.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&local.stderr)
    );
    let report: Value = serde_json::from_str(&stdout(&local)).unwrap();
    assert_eq!(report["rebuilt"], true);
    assert_eq!(report["added"], 1);

    let env_remote = mica_with_env(
        &["reindex", "--json"],
        &[("MICA_SERVER", &url), ("MICA_API_TOKEN", "tok")],
    );
    assert!(
        env_remote.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&env_remote.stderr)
    );
    let report: Value = serde_json::from_str(&stdout(&env_remote)).unwrap();
    assert_eq!(report["rebuilt"], true);

    let override_remote = mica_with_env(
        &["reindex", "--server", &url, "--json"],
        &[
            ("MICA_SERVER", "http://127.0.0.1:1"),
            ("MICA_API_TOKEN", "tok"),
        ],
    );
    assert!(
        override_remote.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&override_remote.stderr)
    );
    let missing_token = mica_with_env(&["reindex", "--json"], &[("MICA_SERVER", &url)]);
    assert!(!missing_token.status.success());
    assert!(
        String::from_utf8_lossy(&missing_token.stderr).contains("MICA_API_TOKEN"),
        "stderr: {}",
        String::from_utf8_lossy(&missing_token.stderr)
    );
}

#[test]
fn large_external_batch_flags_needs_rebuild_until_manual_reindex() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    fs::create_dir_all(root.join("bulk")).unwrap();
    write_file(root, "seed.md", "# Seed\n");
    let server = TestServer::start(root);
    assert_eq!(server.json("/api/notes").as_array().unwrap().len(), 1);

    for index in 0..55 {
        write_file(
            root,
            &format!("bulk/n{index:02}.md"),
            &format!("# Bulk {index}\n"),
        );
    }
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let status = server.json("/api/index");
        if status["needs_rebuild"] == true {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "batch did not flag needs_rebuild in time: {status}"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
    assert_ne!(server.json("/api/notes").as_array().unwrap().len(), 56);

    let (status, report) = server.post("/api/reindex", serde_json::json!({}));
    assert_eq!(status, 200, "reindex report: {report}");
    assert_eq!(report["rebuilt"], true);
    assert_eq!(server.json("/api/notes").as_array().unwrap().len(), 56);
    let index_status = server.json("/api/index");
    assert_eq!(index_status["note_count"], 56);
    assert_eq!(index_status["needs_rebuild"], false);
    assert_eq!(index_status["rebuilding"], false);
    let detail = server.json("/api/note/bulk/n54.md");
    assert_eq!(detail["title"], "Bulk 54");
}

#[test]
fn index_endpoint_reports_status_snapshot() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "one.md", "# One\n");
    write_file(root, "two.md", "# Two\n");
    let server = TestServer::start(root);

    let status = server.json("/api/index");
    assert_eq!(status["note_count"], 2);
    assert!(status["last_rebuild_duration_ms"].is_u64());
    assert_eq!(status["rebuilding"], false);
    assert_eq!(status["needs_rebuild"], false);
    let rebuilt_at = status["last_rebuilt_at"].as_str().unwrap();
    assert_eq!(rebuilt_at.len(), 20, "timestamp: {rebuilt_at}");
    assert_eq!(&rebuilt_at[4..5], "-");
    assert_eq!(&rebuilt_at[7..8], "-");
    assert_eq!(&rebuilt_at[10..11], "T");
    assert_eq!(&rebuilt_at[13..14], ":");
    assert_eq!(&rebuilt_at[16..17], ":");
    assert_eq!(&rebuilt_at[19..20], "Z");
    for (start, end) in [(0, 4), (5, 7), (8, 10), (11, 13), (14, 16), (17, 19)] {
        assert!(
            rebuilt_at[start..end]
                .bytes()
                .all(|byte| byte.is_ascii_digit()),
            "timestamp: {rebuilt_at}"
        );
    }
}

#[test]
fn reindex_endpoint_does_not_block_concurrent_reads() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    for index in 0..200 {
        write_file(
            root,
            &format!("notes/n{index:03}.md"),
            &format!("# Note {index}\n\nBody {index}.\n"),
        );
    }
    let server = TestServer::start(root);
    let port = server.port;
    let done = Arc::new(AtomicBool::new(false));
    let done_flag = Arc::clone(&done);
    let reindex = std::thread::spawn(move || {
        let result = http_request(port, "POST", "/api/reindex", Some(serde_json::json!({})));
        done_flag.store(true, Ordering::SeqCst);
        result
    });
    let deadline = Instant::now() + Duration::from_secs(10);
    while !done.load(Ordering::SeqCst) {
        let (status, _headers, body) = http_get(port, "/api/notes");
        assert_eq!(status, 200, "concurrent read failed: {body}");
        let notes: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(notes.as_array().unwrap().len(), 200);
        assert!(Instant::now() < deadline, "reindex did not finish in time");
    }
    let (status, _headers, body) = reindex.join().unwrap();
    assert_eq!(status, 200, "reindex failed: {body}");
    let report: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(report["rebuilt"], true);
    assert_eq!(report["added"], 200);
}

#[test]
fn cli_reindex_reports_unreachable_server_failure() {
    let output = mica_with_env(
        &["reindex", "--server", "https://127.0.0.1:3999"],
        &[("MICA_API_TOKEN", "tok")],
    );
    assert!(!output.status.success());
    let text = common::stderr(&output);
    assert!(text.contains("unsupported server URL"), "stderr: {text}");
}
