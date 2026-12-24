//! End-to-end CLI tests for the M3 `tags`, `search`, `backlinks` and `graph` commands.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;
use std::path::Path;
use std::process::{Command, Output};

use serde_json::Value;
use tempfile::TempDir;

fn mica(args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_mica"))
        .args(args)
        .output()
        .unwrap()
}

fn run(args: &[&str]) -> Output {
    let output = mica(args);
    assert!(
        output.status.success(),
        "command {args:?} failed: status={:?}\nstdout={}\nstderr={}",
        output.status.code(),
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    output
}

fn stdout(output: &Output) -> String {
    String::from_utf8_lossy(&output.stdout).into_owned()
}

fn stderr(output: &Output) -> String {
    String::from_utf8_lossy(&output.stderr).into_owned()
}

fn write_file(root: &Path, rel: &str, content: &str) {
    let path = root.join(rel);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(path, content).unwrap();
}

fn dir_str(dir: &TempDir) -> &str {
    dir.path().to_str().unwrap()
}

fn search_fixture(root: &Path) {
    write_file(
        root,
        "rust.md",
        concat!(
            "# Rust Ownership\n\n",
            "Ownership and borrowing keep memory safe.\n\n",
            "#rust #systems\n",
        ),
    );
    write_file(
        root,
        "graph.md",
        concat!(
            "# 知识图谱\n\n",
            "知识图谱是把实体连接起来的网络，支持 [[rust|Rust 笔记]]。\n\n",
            "#rust #graph\n",
        ),
    );
    write_file(
        root,
        "other.md",
        "# Unrelated\n\nNothing to see and the end.\n\n#misc\n",
    );
}

#[test]
fn tags_human_and_json_report_accurate_counts() {
    let dir = TempDir::new().unwrap();
    search_fixture(dir.path());

    let human = run(&["tags", dir_str(&dir)]);
    let text = stdout(&human);
    assert!(text.contains("rust (2)"), "stdout: {text}");
    assert!(text.contains("systems (1)"), "stdout: {text}");
    assert!(text.contains("graph (1)"), "stdout: {text}");
    assert!(text.contains("misc (1)"), "stdout: {text}");

    let json = run(&["tags", dir_str(&dir), "--json"]);
    let parsed: Vec<Value> = serde_json::from_str(&stdout(&json)).unwrap();
    let rust = parsed.iter().find(|t| t["tag"] == "rust").unwrap();
    assert_eq!(rust["count"], 2);
    assert_eq!(parsed.len(), 4);
}

#[test]
fn tags_uses_index_and_handles_empty_vault() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "plain.md", "# No Tags\n\nJust body text.\n");

    let output = run(&["tags", dir_str(&dir)]);
    assert_eq!(stdout(&output).trim(), "");
    assert!(dir.path().join(".mica/index.db").is_file());

    let empty = TempDir::new().unwrap();
    let empty_out = run(&["tags", dir_str(&empty), "--json"]);
    let parsed: Vec<Value> = serde_json::from_str(&stdout(&empty_out)).unwrap();
    assert!(parsed.is_empty());
}

#[test]
fn search_fts_handles_english_and_chinese_without_bigram_artifacts() {
    let dir = TempDir::new().unwrap();
    search_fixture(dir.path());

    let english = run(&["search", "ownership", dir_str(&dir)]);
    let english_text = stdout(&english);
    assert!(english_text.contains("rust.md\tRust Ownership"));
    assert!(
        english_text.contains("Ownership and borrowing"),
        "{english_text}"
    );

    let chinese = run(&["search", "知识", dir_str(&dir)]);
    let chinese_text = stdout(&chinese);
    assert!(chinese_text.contains("graph.md\t知识图谱"));
    let snippet_line = chinese_text
        .lines()
        .find(|line| line.starts_with("  "))
        .unwrap();
    assert!(
        snippet_line.contains("知识图谱是把实体连接起来的网络"),
        "snippet: {snippet_line}"
    );
    assert!(
        !snippet_line.contains("知识 识图"),
        "snippet: {snippet_line}"
    );
}

#[test]
fn search_tag_filter_limit_and_json() {
    let dir = TempDir::new().unwrap();
    search_fixture(dir.path());

    let tagged = run(&["search", "memory", dir_str(&dir), "--tag", "rust"]);
    assert!(stdout(&tagged).contains("rust.md"));

    let miss = run(&["search", "memory", dir_str(&dir), "--tag", "graph"]);
    assert_eq!(stdout(&miss).trim(), "");

    let limited = run(&["search", "and", dir_str(&dir), "--limit", "1", "--json"]);
    let limited_hits: Vec<Value> = serde_json::from_str(&stdout(&limited)).unwrap();
    assert_eq!(limited_hits.len(), 1);

    let json = run(&["search", "知识", dir_str(&dir), "--json"]);
    let hits: Vec<Value> = serde_json::from_str(&stdout(&json)).unwrap();
    assert!(!hits.is_empty());
    assert_eq!(hits[0]["note"]["id"], "graph.md");
    assert!(hits[0]["snippet"].as_str().unwrap().contains("知识图谱"));
    assert!(hits[0]["score"].is_number());
}

#[test]
fn search_fuzzy_matches_titles_and_respects_tags() {
    let dir = TempDir::new().unwrap();
    search_fixture(dir.path());

    let fuzzy = run(&["search", "rust owner", dir_str(&dir), "--fuzzy"]);
    let text = stdout(&fuzzy);
    assert!(text.contains("rust.md\tRust Ownership"), "stdout: {text}");

    let filtered = run(&["search", "graph", dir_str(&dir), "--fuzzy", "--tag", "rust"]);
    let filtered_text = stdout(&filtered);
    assert!(
        filtered_text.contains("graph.md"),
        "stdout: {filtered_text}"
    );
    assert!(
        !filtered_text.contains("rust.md"),
        "stdout: {filtered_text}"
    );

    let json = run(&["search", "grap", dir_str(&dir), "--fuzzy", "--json"]);
    let matches: Vec<Value> = serde_json::from_str(&stdout(&json)).unwrap();
    assert!(!matches.is_empty());
    assert!(matches[0]["note"]["id"].is_string());
    assert!(matches[0]["score"].is_number());
}

fn graph_fixture(root: &Path) {
    write_file(root, "a.md", "# Alpha\n\n[[b]] and [[ghost]]\n");
    write_file(root, "b.md", "# Beta\n\n[[c]]\n");
    write_file(root, "c.md", "# Gamma\n\n[[d]]\n");
    write_file(root, "d.md", "# Delta\n");
}

#[test]
fn backlinks_human_and_json() {
    let dir = TempDir::new().unwrap();
    graph_fixture(dir.path());

    let human = run(&["backlinks", "b.md", dir_str(&dir)]);
    assert_eq!(stdout(&human).trim(), "a.md\tAlpha");

    let json = run(&["backlinks", "b.md", dir_str(&dir), "--json"]);
    let links: Vec<Value> = serde_json::from_str(&stdout(&json)).unwrap();
    assert_eq!(links.len(), 1);
    assert_eq!(links[0]["source_id"], "a.md");
    assert_eq!(links[0]["source_title"], "Alpha");
    assert_eq!(links[0]["raw_target"], "b");

    let none = run(&["backlinks", "a.md", dir_str(&dir), "--json"]);
    let empty: Vec<Value> = serde_json::from_str(&stdout(&none)).unwrap();
    assert!(empty.is_empty());
}

#[test]
fn graph_full_json_and_human_summary() {
    let dir = TempDir::new().unwrap();
    graph_fixture(dir.path());

    let json = run(&["graph", dir_str(&dir), "--json"]);
    let graph: Value = serde_json::from_str(&stdout(&json)).unwrap();
    assert_eq!(graph["nodes"].as_array().unwrap().len(), 4);
    let edges = graph["edges"].as_array().unwrap();
    assert_eq!(edges.len(), 3);
    assert!(
        edges
            .iter()
            .any(|e| e["source"] == "a.md" && e["target"] == "b.md" && e["status"] == "resolved")
    );

    let human = run(&["graph", dir_str(&dir)]);
    let text = stdout(&human);
    assert!(text.contains("Nodes: 4"), "stdout: {text}");
    assert!(text.contains("Edges: 3"), "stdout: {text}");
    assert!(text.contains("a.md -> b.md [resolved]"), "stdout: {text}");
}

#[test]
fn graph_center_depth_and_unresolved_options() {
    let dir = TempDir::new().unwrap();
    graph_fixture(dir.path());

    let depth1 = run(&["graph", dir_str(&dir), "--center", "a.md", "--json"]);
    let graph1: Value = serde_json::from_str(&stdout(&depth1)).unwrap();
    let ids1: Vec<&str> = graph1["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|n| n["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids1, vec!["a.md", "b.md"]);

    let depth2 = run(&[
        "graph",
        dir_str(&dir),
        "--center",
        "a.md",
        "--depth",
        "2",
        "--json",
    ]);
    let graph2: Value = serde_json::from_str(&stdout(&depth2)).unwrap();
    let ids2: Vec<&str> = graph2["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|n| n["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids2, vec!["a.md", "b.md", "c.md"]);

    let unresolved = run(&[
        "graph",
        dir_str(&dir),
        "--center",
        "a.md",
        "--include-unresolved",
        "--json",
    ]);
    let graph3: Value = serde_json::from_str(&stdout(&unresolved)).unwrap();
    assert!(
        graph3["edges"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["source"] == "a.md" && e["target"] == "ghost" && e["status"] == "broken")
    );
    assert!(
        graph3["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|n| n["id"] == "ghost" && n["resolved"] == false)
    );
}

#[test]
fn help_and_unknown_subcommand_exit_codes() {
    let help = mica(&["--help"]);
    assert!(help.status.success());
    let help_text = stdout(&help);
    for name in [
        "init",
        "index",
        "audit",
        "parse",
        "tags",
        "search",
        "backlinks",
        "graph",
        "serve",
    ] {
        assert!(help_text.contains(name), "help missing {name}: {help_text}");
    }

    let unknown = mica(&["nope"]);
    assert!(!unknown.status.success());
    assert_eq!(unknown.status.code(), Some(2));
    assert!(!stderr(&unknown).is_empty());
}
