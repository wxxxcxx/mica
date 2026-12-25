//! End-to-end CLI tests for the M2 `index` and `audit` commands.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod common;

use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::{Command, Stdio};

use common::{dir_str, mica, run, stderr, stdout, write_file};
use serde_json::Value;
use tempfile::TempDir;

#[test]
fn index_syncs_then_rebuilds_in_memory() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "alpha.md", "# Alpha\n\n[[beta]]\n");
    write_file(dir.path(), "beta.md", "# Beta\n");

    let first = run(&["index", dir_str(&dir)]);
    assert!(!dir.path().join(".mica/index.db").exists());
    assert!(!dir.path().join(".mica").exists());
    let first_text = stdout(&first);
    assert!(first_text.contains("added=2"), "stdout: {first_text}");

    // Each short-lived CLI run rebuilds the in-memory index from scratch.
    let second = run(&["index", dir_str(&dir)]);
    let second_text = stdout(&second);
    assert!(second_text.contains("added=2"), "stdout: {second_text}");
    assert!(second_text.contains("unchanged=0"), "stdout: {second_text}");

    let rebuilt = run(&["index", dir_str(&dir), "--rebuild"]);
    let rebuilt_text = stdout(&rebuilt);
    assert!(
        rebuilt_text.contains("rebuilt=true"),
        "stdout: {rebuilt_text}"
    );
    assert!(rebuilt_text.contains("added=2"), "stdout: {rebuilt_text}");
    assert!(!dir.path().join(".mica").exists());
}

fn write_audit_fixture(root: &Path) {
    write_file(
        root,
        "alpha.md",
        concat!(
            "# Alpha\n\n",
            "[[beta]]\n",
            "[[ghost]]\n",
            "[[dup]]\n",
            "![missing](Assets/missing.png)\n",
            "![present](Assets/ok.png)\n",
            "![remote](https://example.com/image.png)\n",
        ),
    );
    write_file(root, "beta.md", "# Beta\n\n[[alpha]]\n");
    write_file(root, "lonely.md", "# Lonely\n");
    write_file(root, "x/dup.md", "# Dup X\n");
    write_file(root, "y/dup.md", "# Dup Y\n");
    write_file(root, "broken-fm.md", "---\ntitle: [unclosed\n---\nBody\n");
    write_file(root, "Assets/ok.png", "not really a png");
}

#[test]
fn audit_json_reports_all_finding_kinds() {
    let dir = TempDir::new().unwrap();
    write_audit_fixture(dir.path());

    let output = run(&["audit", dir_str(&dir), "--json"]);
    let report: Value = serde_json::from_str(&stdout(&output)).unwrap();
    let summary = &report["summary"];

    assert_eq!(summary["total_notes"], 6);
    assert_eq!(summary["broken_link_count"], 1);
    assert_eq!(summary["ambiguous_link_count"], 1);
    assert_eq!(summary["orphan_count"], 4);
    assert_eq!(summary["isolated_count"], 4);
    assert_eq!(summary["missing_asset_count"], 1);
    assert_eq!(summary["diagnostic_count"], 1);

    assert_eq!(report["broken_links"][0]["raw_target"], "ghost");
    assert_eq!(report["ambiguous_links"][0]["raw_target"], "dup");
    assert_eq!(report["missing_assets"][0]["target"], "Assets/missing.png");
    assert_eq!(report["parse_diagnostics"][0]["note_id"], "broken-fm.md");
    assert_eq!(
        report["orphan_notes"],
        serde_json::json!(["broken-fm.md", "lonely.md", "x/dup.md", "y/dup.md"])
    );
    assert_eq!(
        report["isolated_notes"],
        serde_json::json!(["broken-fm.md", "lonely.md", "x/dup.md", "y/dup.md"])
    );
}

#[test]
fn audit_human_output_succeeds() {
    let dir = TempDir::new().unwrap();
    write_audit_fixture(dir.path());

    let output = run(&["audit", dir_str(&dir)]);
    let text = stdout(&output);
    assert!(text.contains("Broken links: 1"), "stdout: {text}");
    assert!(text.contains("ghost"), "stdout: {text}");
    assert!(text.contains("Assets/missing.png"), "stdout: {text}");
}

#[test]
fn audit_syncs_before_reporting() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "note.md", "# Note\n\n[[missing]]\n");

    let output = run(&["audit", dir_str(&dir), "--json"]);
    let report: Value = serde_json::from_str(&stdout(&output)).unwrap();
    assert_eq!(report["summary"]["total_notes"], 1);
    assert_eq!(report["summary"]["broken_link_count"], 1);
}

#[test]
fn existing_parse_and_tags_commands_still_work() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "note.md",
        "# Hello World\n\n#alpha and #beta\n\n[[other]]\n",
    );

    let note_path = dir.path().join("note.md");
    let parse = run(&["parse", note_path.to_str().unwrap()]);
    let parse_text = stdout(&parse);
    assert!(parse_text.contains("title: Hello World"));
    assert!(parse_text.contains("alpha"));

    let tags = run(&["tags", dir_str(&dir)]);
    let tags_text = stdout(&tags);
    assert!(tags_text.contains("alpha"), "stdout: {tags_text}");
    assert!(tags_text.contains("beta"), "stdout: {tags_text}");
}

#[test]
fn index_and_audit_report_usage_and_missing_directory_errors() {
    let dir = TempDir::new().unwrap();
    let index_bad = mica(&["index", dir_str(&dir), "--bogus"]);
    assert_eq!(index_bad.status.code(), Some(2));
    assert!(stderr(&index_bad).contains("--bogus"));

    let audit_bad = mica(&["audit", dir_str(&dir), "--bogus"]);
    assert_eq!(audit_bad.status.code(), Some(2));
    assert!(stderr(&audit_bad).contains("--bogus"));

    let missing = dir.path().join("missing");
    let missing_str = missing.to_str().unwrap();
    let index_missing = mica(&["index", missing_str]);
    assert_eq!(index_missing.status.code(), Some(1));
    let audit_missing = mica(&["audit", missing_str]);
    assert_eq!(audit_missing.status.code(), Some(1));
}

#[test]
fn existing_serve_command_starts_and_reports_address() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "note.md", "# Note\n");
    let mut child = Command::new(env!("CARGO_BIN_EXE_mica"))
        .args(["serve", "--port", "0", "--root", dir_str(&dir)])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let stdout = child.stdout.take().unwrap();
    let mut line = String::new();
    BufReader::new(stdout).read_line(&mut line).unwrap();
    assert!(line.contains("Mica serving"), "stdout: {line}");
    let _ = child.kill();
    let _ = child.wait();
}
