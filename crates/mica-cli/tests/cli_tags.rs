//! End-to-end CLI tests for `mica tags` subcommands and `#tag` search mode.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod common;

use std::fs;
use std::path::Path;

use common::{dir_str, run, stdout, write_file};
use serde_json::Value;
use tempfile::TempDir;

fn fixture(root: &Path) {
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
fn tags_listing_remains_backward_compatible() {
    let dir = TempDir::new().unwrap();
    fixture(dir.path());

    let human = run(&["tags", dir_str(&dir)]);
    let text = stdout(&human);
    assert!(text.contains("rust (2)"), "{text}");
    assert!(text.contains("keep (2)"), "{text}");
    assert!(text.contains("rust/async (1)"), "{text}");

    let json = run(&["tags", dir_str(&dir), "--json"]);
    let parsed: Vec<Value> = serde_json::from_str(&stdout(&json)).unwrap();
    let rust = parsed.iter().find(|entry| entry["tag"] == "rust").unwrap();
    assert_eq!(rust["count"], 2);
}

#[test]
fn tags_rename_plans_then_updates_frontmatter_and_inline() {
    let dir = TempDir::new().unwrap();
    fixture(dir.path());
    let yaml_before = fs::read_to_string(dir.path().join("yaml.md")).unwrap();

    let planned = run(&[
        "tags",
        "rename",
        "#rust",
        "systems",
        dir_str(&dir),
        "--dry-run",
        "--json",
    ]);
    let plan: Value = serde_json::from_str(&stdout(&planned)).unwrap();
    assert_eq!(plan["op"], "rename");
    assert_eq!(plan["from"], serde_json::json!(["rust"]));
    assert_eq!(plan["to"], "systems");
    assert_eq!(plan["affected_notes"].as_array().unwrap().len(), 2);
    assert_eq!(
        fs::read_to_string(dir.path().join("yaml.md")).unwrap(),
        yaml_before
    );

    let applied = run(&["tags", "rename", "rust", "systems", dir_str(&dir), "--json"]);
    let report: Value = serde_json::from_str(&stdout(&applied)).unwrap();
    assert_eq!(report["op"], "rename");
    assert_eq!(report["frontmatter_updates"], 2);
    assert_eq!(report["inline_updates"], 2);

    let yaml = fs::read_to_string(dir.path().join("yaml.md")).unwrap();
    assert!(yaml.starts_with("---\n"), "{yaml}");
    assert!(yaml.contains("systems"), "{yaml}");
    assert!(yaml.contains("Body #systems text."), "{yaml}");
    let toml = fs::read_to_string(dir.path().join("toml.md")).unwrap();
    assert!(toml.starts_with("+++\n"), "{toml}");
    assert!(toml.contains("tags = [\"systems\"]"), "{toml}");
    let nested = fs::read_to_string(dir.path().join("nested.md")).unwrap();
    assert!(nested.contains("#rust/async"), "{nested}");

    let listed = run(&["tags", dir_str(&dir), "--json"]);
    let tags: Vec<Value> = serde_json::from_str(&stdout(&listed)).unwrap();
    let systems = tags.iter().find(|entry| entry["tag"] == "systems").unwrap();
    assert_eq!(systems["count"], 2);
    assert!(tags.iter().all(|entry| entry["tag"] != "rust"));
}

#[test]
fn tags_merge_and_delete_work_with_dry_run_and_json() {
    let dir = TempDir::new().unwrap();
    fixture(dir.path());

    let merge_plan = run(&[
        "tags",
        "merge",
        "gamma",
        "--from",
        "alpha",
        "--from",
        "beta",
        dir_str(&dir),
        "--dry-run",
        "--json",
    ]);
    let plan: Value = serde_json::from_str(&stdout(&merge_plan)).unwrap();
    assert_eq!(plan["op"], "merge");
    assert_eq!(plan["from"], serde_json::json!(["alpha", "beta"]));
    assert_eq!(plan["affected_notes"].as_array().unwrap().len(), 1);

    let merged = run(&[
        "tags",
        "merge",
        "gamma",
        "--from",
        "alpha",
        "--from",
        "beta",
        dir_str(&dir),
        "--json",
    ]);
    let report: Value = serde_json::from_str(&stdout(&merged)).unwrap();
    assert_eq!(report["op"], "merge");
    assert_eq!(report["updated_notes"], serde_json::json!(["merge.md"]));
    let merge_note = fs::read_to_string(dir.path().join("merge.md")).unwrap();
    assert!(!merge_note.contains("alpha"), "{merge_note}");
    assert!(!merge_note.contains("beta"), "{merge_note}");
    assert_eq!(merge_note.matches("gamma").count(), 4, "{merge_note}");

    let delete_plan = run(&[
        "tags",
        "delete",
        "rust/async",
        dir_str(&dir),
        "--dry-run",
        "--json",
    ]);
    let plan: Value = serde_json::from_str(&stdout(&delete_plan)).unwrap();
    assert_eq!(plan["op"], "delete");
    assert_eq!(plan["from"], serde_json::json!(["rust/async"]));
    assert!(plan["to"].is_null());

    let deleted = run(&["tags", "delete", "rust/async", dir_str(&dir), "--json"]);
    let report: Value = serde_json::from_str(&stdout(&deleted)).unwrap();
    assert_eq!(report["op"], "delete");
    assert_eq!(report["updated_notes"], serde_json::json!(["nested.md"]));
    let nested = fs::read_to_string(dir.path().join("nested.md")).unwrap();
    assert!(nested.contains("keep"), "{nested}");
    assert!(!nested.contains("- rust/async"), "{nested}");
    assert!(nested.contains("Nested ."), "{nested}");

    let listed = run(&["tags", dir_str(&dir), "--json"]);
    let tags: Vec<Value> = serde_json::from_str(&stdout(&listed)).unwrap();
    assert!(tags.iter().all(|entry| entry["tag"] != "rust/async"));
}

#[test]
fn search_hash_query_uses_tag_mode() {
    let dir = TempDir::new().unwrap();
    fixture(dir.path());

    let output = run(&["search", "#rust", dir_str(&dir), "--json"]);
    let hits: Vec<Value> = serde_json::from_str(&stdout(&output)).unwrap();
    let paths: Vec<&str> = hits
        .iter()
        .map(|hit| hit["note"]["id"].as_str().unwrap())
        .collect();
    assert_eq!(paths, vec!["toml.md", "yaml.md", "nested.md"]);
    assert_eq!(hits[0]["score"], 2.0);
    assert_eq!(hits[2]["score"], 1.0);

    let limited = run(&["search", "#rust", dir_str(&dir), "--limit", "1", "--json"]);
    let limited_hits: Vec<Value> = serde_json::from_str(&stdout(&limited)).unwrap();
    assert_eq!(limited_hits.len(), 1);
    assert_eq!(limited_hits[0]["note"]["id"], "toml.md");

    let filtered = run(&[
        "search",
        "#rust/async",
        dir_str(&dir),
        "--tag",
        "keep",
        "--json",
    ]);
    let filtered_hits: Vec<Value> = serde_json::from_str(&stdout(&filtered)).unwrap();
    assert_eq!(filtered_hits.len(), 1);
    assert_eq!(filtered_hits[0]["note"]["id"], "nested.md");

    let miss = run(&[
        "search",
        "#rust/async",
        dir_str(&dir),
        "--tag",
        "gamma",
        "--json",
    ]);
    let miss_hits: Vec<Value> = serde_json::from_str(&stdout(&miss)).unwrap();
    assert!(miss_hits.is_empty());

    let human = run(&["search", "#rust/async", dir_str(&dir)]);
    let text = stdout(&human);
    assert!(text.contains("nested.md\tNested"), "{text}");
}
