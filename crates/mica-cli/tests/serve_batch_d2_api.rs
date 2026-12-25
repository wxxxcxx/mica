//! HTTP and CLI coverage for Batch D2: global graph and attachment text search.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod common;

use std::fs;
use std::process::Command;

use common::{TestServer, dir_str, run, stdout, write_file};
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
    command.output().unwrap()
}

#[test]
fn api_global_graph_scope_limit_and_local_compatibility() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(
        root,
        "alpha.md",
        "---\ntitle: Alpha\ntags: [rust, project]\n---\n\n# Alpha\n\n[[beta]]\n",
    );
    write_file(
        root,
        "beta.md",
        "---\ntitle: Beta\ntags: [rust]\n---\n\n# Beta\n",
    );
    write_file(root, "gamma.md", "# Gamma\n");
    let server = TestServer::start(root);

    let graph = server.json("/api/graph?scope=global");
    assert_eq!(graph["truncated"], false);
    assert!(
        graph["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|node| node["id"] == "#rust" && node["kind"] == "tag")
    );
    assert!(
        graph["edges"]
            .as_array()
            .unwrap()
            .iter()
            .any(|edge| edge["source"] == "alpha.md"
                && edge["target"] == "#rust"
                && edge["relation"] == "tag")
    );
    assert!(
        graph["edges"]
            .as_array()
            .unwrap()
            .iter()
            .any(|edge| edge["source"] == "alpha.md"
                && edge["target"] == "beta.md"
                && edge["relation"] == "link")
    );

    let limited = server.json("/api/graph?scope=global&limit=2");
    assert_eq!(limited["truncated"], true);
    assert_eq!(limited["nodes"].as_array().unwrap().len(), 2);
    let kept: Vec<&str> = limited["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|node| node["id"].as_str().unwrap())
        .collect();
    assert!(
        limited["edges"]
            .as_array()
            .unwrap()
            .iter()
            .all(|edge| kept.contains(&edge["source"].as_str().unwrap())
                && kept.contains(&edge["target"].as_str().unwrap()))
    );

    let local = server.json("/api/graph?scope=local&center=alpha.md&depth=1");
    assert_eq!(local["truncated"], false);
    assert!(
        local["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .all(|node| node["kind"] == "note" && !node["id"].as_str().unwrap().starts_with('#'))
    );
    let (status, _) = server.get("/api/graph?scope=bogus");
    assert_eq!(status, 400);
}

#[test]
fn api_attachment_search_switch_and_result_kinds() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "note.md", "# Note\n\nordinary note words\n");
    write_file(
        root,
        "Assets/guide.txt",
        "Unique attachment phrase lobster.\n",
    );
    write_file(root, "Assets/big.txt", &"a".repeat(1024 * 1024 + 1));
    let server = TestServer::start(root);

    let (status, config) = server.call(
        "PUT",
        "/api/config",
        Some(json!({"search": {"attachments": true}})),
    );
    assert_eq!(status, 200, "{config}");
    assert_eq!(config["search"]["attachments"]["value"], true);
    let _ = server.call("POST", "/api/reindex", None);
    let hits = server.json("/api/search?q=lobster");
    let attachment = hits
        .as_array()
        .unwrap()
        .iter()
        .find(|hit| hit["kind"] == "attachment")
        .unwrap();
    assert_eq!(attachment["path"], "Assets/guide.txt");
    assert_eq!(attachment["attachment_path"], "Assets/guide.txt");
    assert!(attachment["snippet"].as_str().unwrap().contains("lobster"));
    assert!(
        hits.as_array()
            .unwrap()
            .iter()
            .all(|hit| hit["path"] != "Assets/big.txt")
    );

    let notes = server.json("/api/search?q=ordinary");
    assert_eq!(notes[0]["kind"], "note");

    let (status, config) = server.call(
        "PUT",
        "/api/config",
        Some(json!({"search": {"attachments": false}})),
    );
    assert_eq!(status, 200, "{config}");
    let _ = server.call("POST", "/api/reindex", None);
    let hits = server.json("/api/search?q=lobster");
    assert!(
        hits.as_array()
            .unwrap()
            .iter()
            .all(|hit| hit["kind"] == "note")
    );
}

#[test]
fn cli_graph_global_and_attachment_search_work_local_and_remote() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "note.md", "# Note\n\n[[other]]\n");
    write_file(
        root,
        "other.md",
        "---\ntitle: Other\ntags: [demo]\n---\n\n# Other\n",
    );
    write_file(root, "Assets/guide.txt", "local attachment needle\n");

    let graph_out = run(&["graph", dir_str(&dir), "--global", "--json"]);
    let graph: Value = serde_json::from_str(&stdout(&graph_out)).unwrap();
    assert!(
        graph["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|node| node["id"] == "#demo" && node["kind"] == "tag")
    );
    assert!(
        graph["edges"]
            .as_array()
            .unwrap()
            .iter()
            .any(|edge| edge["relation"] == "tag")
    );

    // Enable attachment search in .mica.toml and search locally.
    fs::write(root.join(".mica.toml"), "[search]\nattachments = true\n").unwrap();
    let search_out = run(&["search", "needle", dir_str(&dir), "--json"]);
    let hits: Value = serde_json::from_str(&stdout(&search_out)).unwrap();
    assert!(
        hits.as_array()
            .unwrap()
            .iter()
            .any(|hit| hit["kind"] == "attachment" && hit["attachment_path"] == "Assets/guide.txt")
    );

    let server = TestServer::start_with_env(root, &[("MICA_API_TOKEN", "tok")]);
    let url = format!("http://127.0.0.1:{}", server.port);
    let remote_graph = run_remote(&url, "tok", &["graph", "--global", "--json"]);
    assert!(remote_graph.status.success());
    let graph: Value = serde_json::from_str(&stdout(&remote_graph)).unwrap();
    assert!(
        graph["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|node| node["id"] == "#demo")
    );
    let remote_search = run_remote(&url, "tok", &["search", "needle", "--json"]);
    assert!(remote_search.status.success());
    let hits: Value = serde_json::from_str(&stdout(&remote_search)).unwrap();
    assert!(
        hits.as_array()
            .unwrap()
            .iter()
            .any(|hit| hit["kind"] == "attachment" && hit["path"] == "Assets/guide.txt")
    );
}
