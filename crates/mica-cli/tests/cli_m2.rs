//! End-to-end CLI tests for the M2 `init`, `index` and `audit` commands.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::{Command, Output, Stdio};

use mica_core::{FrontmatterFormat, TokenizerKind, VaultConfig};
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

#[test]
fn init_yes_writes_default_config_and_hints_gitignore() {
    let dir = TempDir::new().unwrap();
    let output = run(&["init", dir_str(&dir), "--yes"]);

    let config_path = dir.path().join(".mica.toml");
    assert!(config_path.is_file());
    assert_eq!(
        VaultConfig::load(dir.path()).unwrap(),
        VaultConfig::default()
    );

    let text = stdout(&output);
    assert!(text.contains(".mica.toml"), "stdout: {text}");
    assert!(text.contains(".gitignore"), "stdout: {text}");
    assert!(!dir.path().join(".gitignore").exists());
}

#[test]
fn init_refuses_to_overwrite_without_force() {
    let dir = TempDir::new().unwrap();
    run(&["init", dir_str(&dir), "--yes"]);
    let config_path = dir.path().join(".mica.toml");
    let original = fs::read_to_string(&config_path).unwrap();

    let output = mica(&["init", dir_str(&dir), "--yes", "--tokenizer", "trigram"]);

    assert!(!output.status.success());
    assert_eq!(output.status.code(), Some(1));
    assert!(stderr(&output).contains(".mica.toml"));
    assert_eq!(fs::read_to_string(&config_path).unwrap(), original);
}

#[test]
fn init_force_applies_all_flags() {
    let dir = TempDir::new().unwrap();
    run(&["init", dir_str(&dir), "--yes"]);

    run(&[
        "init",
        dir_str(&dir),
        "--yes",
        "--force",
        "--tokenizer",
        "trigram",
        "--frontmatter",
        "toml",
        "--ignore",
        "drafts",
        "--ignore",
        "private",
        "--naming",
        "{{date}}-{{slug}}",
    ]);

    let config = VaultConfig::load(dir.path()).unwrap();
    assert_eq!(config.search.tokenizer, TokenizerKind::Trigram);
    assert_eq!(config.frontmatter_format, FrontmatterFormat::Toml);
    assert_eq!(
        config.ignore,
        vec!["drafts".to_owned(), "private".to_owned()]
    );
    assert_eq!(config.naming.template, "{{date}}-{{slug}}");
}

#[test]
fn init_reports_usage_errors_with_exit_code_two() {
    let dir = TempDir::new().unwrap();
    let bad_flag = mica(&["init", dir_str(&dir), "--yes", "--bogus"]);
    assert_eq!(bad_flag.status.code(), Some(2));
    assert!(stderr(&bad_flag).contains("--bogus"));

    let bad_tokenizer = mica(&["init", dir_str(&dir), "--yes", "--tokenizer", "nope"]);
    assert_eq!(bad_tokenizer.status.code(), Some(2));
    assert!(stderr(&bad_tokenizer).contains("nope"));

    let bad_frontmatter = mica(&["init", dir_str(&dir), "--yes", "--frontmatter", "nope"]);
    assert_eq!(bad_frontmatter.status.code(), Some(2));
    assert!(!dir.path().join(".mica.toml").exists());
}

#[test]
fn init_missing_directory_fails_with_exit_code_one() {
    let dir = TempDir::new().unwrap();
    let missing = dir.path().join("does-not-exist");
    let output = mica(&["init", missing.to_str().unwrap(), "--yes"]);
    assert_eq!(output.status.code(), Some(1));
    assert!(stderr(&output).contains("does-not-exist"));
}

#[test]
fn index_syncs_then_rebuilds() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "alpha.md", "# Alpha\n\n[[beta]]\n");
    write_file(dir.path(), "beta.md", "# Beta\n");

    let first = run(&["index", dir_str(&dir)]);
    assert!(dir.path().join(".mica/index.db").is_file());
    let first_text = stdout(&first);
    assert!(first_text.contains("added=2"), "stdout: {first_text}");

    let second = run(&["index", dir_str(&dir)]);
    let second_text = stdout(&second);
    assert!(second_text.contains("unchanged=2"), "stdout: {second_text}");

    let rebuilt = run(&["index", dir_str(&dir), "--rebuild"]);
    let rebuilt_text = stdout(&rebuilt);
    assert!(
        rebuilt_text.contains("rebuilt=true"),
        "stdout: {rebuilt_text}"
    );
    assert!(rebuilt_text.contains("added=2"), "stdout: {rebuilt_text}");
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
            "![missing](assets/missing.png)\n",
            "![present](assets/ok.png)\n",
            "![remote](https://example.com/image.png)\n",
        ),
    );
    write_file(root, "beta.md", "# Beta\n\n[[alpha]]\n");
    write_file(root, "lonely.md", "# Lonely\n");
    write_file(root, "x/dup.md", "# Dup X\n");
    write_file(root, "y/dup.md", "# Dup Y\n");
    write_file(root, "broken-fm.md", "---\ntitle: [unclosed\n---\nBody\n");
    write_file(root, "assets/ok.png", "not really a png");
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
    assert_eq!(report["missing_assets"][0]["target"], "assets/missing.png");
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
    assert!(text.contains("assets/missing.png"), "stdout: {text}");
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
