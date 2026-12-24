//! HTTP integration tests for tag operations and `#tag` search mode.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod common;

use std::fs;
use std::path::Path;

use common::{TestServer, write_file};
use serde_json::json;
use tempfile::TempDir;

fn read(root: &Path, rel: &str) -> String {
    fs::read_to_string(root.join(rel)).unwrap()
}

fn tag_fixture(root: &Path) {
    write_file(
        root,
        "yaml.md",
        "---\ntitle: YAML\ntags: [rust, keep]\n---\n\n# YAML\n\nBody #rust text.\n",
    );
    write_file(
        root,
        "toml.md",
        "+++\ntitle = \"Toml\"\ntags = [\"rust\"]\n+++\n\n# Toml\n\nToml #rust.\n",
    );
    write_file(
        root,
        "nested.md",
        "---\ntitle: Nested\ntags: [rust/async, keep]\n---\n\n# Nested\n\nNested #rust/async.\n",
    );
    write_file(
        root,
        "merge.md",
        "---\ntitle: Merge\ntags: [alpha, beta, gamma]\n---\n\n# Merge\n\n#alpha #beta #gamma\n",
    );
}

#[test]
fn rename_tag_plans_on_dry_run_and_updates_notes() {
    let dir = TempDir::new().unwrap();
    tag_fixture(dir.path());
    let server = TestServer::start(dir.path());
    let yaml_before = read(dir.path(), "yaml.md");

    let (status, plan) = server.post(
        "/api/tags/rename",
        json!({"from": "#rust", "to": "systems", "dry_run": true}),
    );
    assert_eq!(status, 200, "plan: {plan}");
    assert_eq!(plan["op"], "rename");
    assert_eq!(plan["from"], json!(["rust"]));
    assert_eq!(plan["to"], "systems");
    assert_eq!(plan["affected_notes"].as_array().unwrap().len(), 2);
    assert_eq!(read(dir.path(), "yaml.md"), yaml_before);

    let (status, report) =
        server.post("/api/tags/rename", json!({"from": "rust", "to": "systems"}));
    assert_eq!(status, 200, "report: {report}");
    assert_eq!(report["op"], "rename");
    assert_eq!(report["frontmatter_updates"], 2);
    assert_eq!(report["inline_updates"], 2);
    assert_eq!(report["updated_notes"], json!(["toml.md", "yaml.md"]));

    let yaml = read(dir.path(), "yaml.md");
    assert!(yaml.starts_with("---\n"), "{yaml}");
    assert!(yaml.contains("systems"), "{yaml}");
    assert!(yaml.contains("Body #systems text."), "{yaml}");
    let toml = read(dir.path(), "toml.md");
    assert!(toml.starts_with("+++\n"), "{toml}");
    assert!(toml.contains("tags = [\"systems\"]"), "{toml}");
    assert!(toml.contains("Toml #systems."), "{toml}");
    let nested = read(dir.path(), "nested.md");
    assert!(nested.contains("#rust/async"), "{nested}");

    let (status, tags) = server.get("/api/tags");
    assert_eq!(status, 200);
    assert_eq!(tags["systems"], 2);
    assert!(tags.get("rust").is_none(), "{tags}");

    let (status, _) = server.post(
        "/api/tags/rename",
        json!({"from": "systems", "to": "123", "dry_run": true}),
    );
    assert_eq!(status, 400);
    let (status, _) = server.post(
        "/api/tags/rename",
        json!({"from": "systems", "to": "ok", "extra": true}),
    );
    assert_eq!(status, 400);
    let (status, _) = server.call("DELETE", "/api/tags/systems?bogus=1", None);
    assert_eq!(status, 400);
}

#[test]
fn merge_tags_combines_sources_into_target() {
    let dir = TempDir::new().unwrap();
    tag_fixture(dir.path());
    let server = TestServer::start(dir.path());

    let (status, report) = server.post(
        "/api/tags/merge",
        json!({"sources": ["alpha", "beta"], "target": "gamma"}),
    );
    assert_eq!(status, 200, "report: {report}");
    assert_eq!(report["op"], "merge");
    assert_eq!(report["from"], json!(["alpha", "beta"]));
    assert_eq!(report["to"], "gamma");
    assert_eq!(report["updated_notes"], json!(["merge.md"]));
    assert_eq!(report["frontmatter_updates"], 1);
    assert_eq!(report["inline_updates"], 2);

    let merged = read(dir.path(), "merge.md");
    assert!(!merged.contains("alpha"), "{merged}");
    assert!(!merged.contains("beta"), "{merged}");
    assert_eq!(merged.matches("gamma").count(), 4, "{merged}");
    assert!(merged.contains("#gamma #gamma #gamma"), "{merged}");

    let (status, plan) = server.post(
        "/api/tags/merge",
        json!({"sources": ["gamma"], "target": "final", "dry_run": true}),
    );
    assert_eq!(status, 200, "plan: {plan}");
    assert_eq!(plan["op"], "merge");
    assert_eq!(plan["affected_notes"].as_array().unwrap().len(), 1);
    assert!(read(dir.path(), "merge.md").contains("gamma"));
}

#[test]
fn delete_tag_handles_nested_path_and_dry_run() {
    let dir = TempDir::new().unwrap();
    tag_fixture(dir.path());
    let server = TestServer::start(dir.path());
    let nested_before = read(dir.path(), "nested.md");

    let (status, plan) = server.call("DELETE", "/api/tags/rust/async?dry_run=true", None);
    assert_eq!(status, 200, "plan: {plan}");
    assert_eq!(plan["op"], "delete");
    assert_eq!(plan["from"], json!(["rust/async"]));
    assert!(plan["to"].is_null());
    assert_eq!(plan["affected_notes"].as_array().unwrap().len(), 1);
    assert_eq!(read(dir.path(), "nested.md"), nested_before);

    let (status, report) = server.call("DELETE", "/api/tags/rust/async", None);
    assert_eq!(status, 200, "report: {report}");
    assert_eq!(report["op"], "delete");
    assert_eq!(report["updated_notes"], json!(["nested.md"]));
    assert_eq!(report["frontmatter_updates"], 1);
    assert_eq!(report["inline_updates"], 1);

    let nested = read(dir.path(), "nested.md");
    assert!(nested.contains("keep"), "{nested}");
    assert!(!nested.contains("- rust/async"), "{nested}");
    assert!(nested.contains("Nested ."), "{nested}");

    let (status, tags) = server.get("/api/tags");
    assert_eq!(status, 200);
    assert!(tags.get("rust/async").is_none(), "{tags}");
    assert_eq!(tags["keep"], 2);
}

#[test]
fn search_endpoint_supports_hash_queries_and_tag_mode() {
    let dir = TempDir::new().unwrap();
    tag_fixture(dir.path());
    let server = TestServer::start(dir.path());

    let (status, hits) = server.get("/api/search?q=%23rust");
    assert_eq!(status, 200, "hits: {hits}");
    let hits = hits.as_array().unwrap();
    let paths: Vec<&str> = hits
        .iter()
        .map(|hit| hit["path"].as_str().unwrap())
        .collect();
    assert_eq!(paths, vec!["toml.md", "yaml.md", "nested.md"]);
    assert_eq!(hits[0]["score"], 2.0);
    assert_eq!(hits[1]["score"], 2.0);
    assert_eq!(hits[2]["score"], 1.0);
    assert!(hits[0]["snippet"].is_null());

    let (status, mode_hits) = server.get("/api/search?q=rust&mode=tag");
    assert_eq!(status, 200, "mode hits: {mode_hits}");
    let mode_paths: Vec<&str> = mode_hits
        .as_array()
        .unwrap()
        .iter()
        .map(|hit| hit["path"].as_str().unwrap())
        .collect();
    assert_eq!(mode_paths, vec!["toml.md", "yaml.md", "nested.md"]);

    let (status, exact) = server.get("/api/search?q=%23rust%2Fasync");
    assert_eq!(status, 200, "exact: {exact}");
    let exact = exact.as_array().unwrap();
    assert_eq!(exact.len(), 1);
    assert_eq!(exact[0]["path"], "nested.md");
    assert_eq!(exact[0]["score"], 2.0);

    let (status, filtered) = server.get("/api/search?q=%23rust&tag=keep&limit=1");
    assert_eq!(status, 200, "filtered: {filtered}");
    let filtered = filtered.as_array().unwrap();
    assert_eq!(filtered.len(), 1);
    assert_eq!(filtered[0]["path"], "yaml.md");
}
