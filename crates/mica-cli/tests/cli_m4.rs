//! End-to-end CLI tests for the M4 `new`, `edit` and `rename` commands.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod common;

use std::fs;
use std::path::Path;

use common::{dir_str, mica, run, stderr, stdout, write_file};
use serde_json::Value;
use tempfile::TempDir;

fn read(root: &Path, rel: &str) -> String {
    fs::read_to_string(root.join(rel)).unwrap()
}

#[test]
fn new_creates_yaml_note_and_reports_json() {
    let dir = TempDir::new().unwrap();
    let out = run(&[
        "new",
        "My First Note",
        dir_str(&dir),
        "--tag",
        "rust",
        "--alias",
        "mfn",
        "--body",
        "Hello body",
        "--date",
        "2026-01-02",
    ]);
    assert!(stdout(&out).contains("created my-first-note.md"));
    let content = read(dir.path(), "my-first-note.md");
    assert!(content.starts_with("---\n"), "content: {content}");
    assert!(
        content.contains("title: My First Note"),
        "content: {content}"
    );
    assert!(content.contains("- rust"), "content: {content}");
    assert!(content.contains("- mfn"), "content: {content}");
    assert!(content.contains("# My First Note"), "content: {content}");
    assert!(content.contains("Hello body"), "content: {content}");

    let json = run(&["new", "Json Note", dir_str(&dir), "--tag", "cli", "--json"]);
    let summary: Value = serde_json::from_str(&stdout(&json)).unwrap();
    assert_eq!(summary["id"], "json-note.md");
    assert_eq!(summary["title"], "Json Note");
    assert_eq!(summary["frontmatter_format"], "Yaml");
    assert_eq!(summary["tags"], serde_json::json!(["cli"]));
}

#[test]
fn new_honors_config_format_template_and_path_override() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        ".mica.toml",
        "frontmatter_format = \"toml\"\n\n[naming]\ntemplate = \"{{date}}-{{slug}}\"\n",
    );
    let out = run(&[
        "new",
        "Hello World",
        dir_str(&dir),
        "--date",
        "2026-05-06",
        "--tag",
        "t",
    ]);
    assert!(stdout(&out).contains("created 2026-05-06-hello-world.md"));
    let content = read(dir.path(), "2026-05-06-hello-world.md");
    assert!(content.starts_with("+++\n"), "content: {content}");
    assert!(content.contains("title = \"Hello World\""), "{content}");
    assert!(content.contains("tags = [\"t\"]"), "{content}");

    let explicit = run(&[
        "new",
        "Ignored Title",
        dir_str(&dir),
        "--path",
        "notes/custom.md",
        "--folder",
        "other",
        "--format",
        "none",
    ]);
    assert!(stdout(&explicit).contains("created notes/custom.md"));
    let content = read(dir.path(), "notes/custom.md");
    assert!(content.starts_with("# Ignored Title"), "{content}");
    assert!(!content.contains("+++"));

    let folder = run(&[
        "new",
        "Foldered",
        dir_str(&dir),
        "--folder",
        "sub",
        "--date",
        "2026-05-06",
    ]);
    assert!(stdout(&folder).contains("created sub/2026-05-06-foldered.md"));
}

#[test]
fn new_rejects_duplicates_and_invalid_format() {
    let dir = TempDir::new().unwrap();
    run(&["new", "Same", dir_str(&dir)]);
    let duplicate = mica(&["new", "Same", dir_str(&dir)]);
    assert!(!duplicate.status.success());
    assert!(
        stderr(&duplicate).contains("already exists"),
        "stderr: {}",
        stderr(&duplicate)
    );

    let bad_format = mica(&["new", "Other", dir_str(&dir), "--format", "xml"]);
    assert!(!bad_format.status.success());
    assert!(
        stderr(&bad_format).contains("invalid --format"),
        "stderr: {}",
        stderr(&bad_format)
    );
    assert!(!dir.path().join("other.md").exists());

    let bad_path = mica(&["new", "Orphan", dir_str(&dir), "--path", "notes/orphan.txt"]);
    assert!(!bad_path.status.success());
    assert!(
        stderr(&bad_path).contains("must end with .md"),
        "stderr: {}",
        stderr(&bad_path)
    );
    assert!(!dir.path().join("notes/orphan.txt").exists());
}

#[test]
fn new_supports_explicit_json_and_toml_formats() {
    let dir = TempDir::new().unwrap();
    let json = run(&[
        "new",
        "Json Format",
        dir_str(&dir),
        "--format",
        "json",
        "--tag",
        "t",
    ]);
    assert!(stdout(&json).contains("created json-format.md"));
    let content = read(dir.path(), "json-format.md");
    assert!(content.starts_with("{\n"), "content: {content}");
    assert!(content.contains("\"title\": \"Json Format\""), "{content}");

    let toml = run(&["new", "Toml Format", dir_str(&dir), "--format", "toml"]);
    assert!(stdout(&toml).contains("created toml-format.md"));
    let content = read(dir.path(), "toml-format.md");
    assert!(content.starts_with("+++\n"), "content: {content}");
    assert!(content.contains("title = \"Toml Format\""), "{content}");
}

#[test]
fn edit_patches_yaml_frontmatter_and_extra_fields() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "note.md",
        concat!(
            "---\n",
            "title: Old\n",
            "tags:\n",
            "  - rust\n",
            "aliases:\n",
            "  - old\n",
            "extra: keep\n",
            "---\n\n",
            "# Old\n\n",
            "Body line.\n",
        ),
    );
    let out = run(&[
        "edit",
        "note.md",
        dir_str(&dir),
        "--set-title",
        "New",
        "--add-tag",
        "cli",
        "--remove-tag",
        "rust",
        "--add-alias",
        "n",
        "--remove-alias",
        "old",
        "--set",
        "draft=true",
        "--set",
        "count=3",
        "--set",
        "label=plain",
        "--unset",
        "extra",
        "--updated",
        "2026-02-03",
        "--json",
    ]);
    let summary: Value = serde_json::from_str(&stdout(&out)).unwrap();
    assert_eq!(summary["title"], "New");
    assert_eq!(summary["tags"], serde_json::json!(["cli"]));
    assert_eq!(summary["aliases"], serde_json::json!(["n"]));
    assert_eq!(summary["updated"], "2026-02-03");
    assert_eq!(summary["extra"]["draft"], true);
    assert_eq!(summary["extra"]["count"], 3);
    assert_eq!(summary["extra"]["label"], "plain");
    assert!(summary["extra"].get("extra").is_none());

    let content = read(dir.path(), "note.md");
    assert!(content.contains("# Old\n\nBody line.\n"), "{content}");
}

#[test]
fn edit_toml_preserves_comments_and_format() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "note.md",
        concat!(
            "+++\n",
            "# keep this comment\n",
            "title = \"Old\"\n",
            "tags = [\"rust\"]\n",
            "+++\n\n",
            "# Old\n\n",
            "Body.\n",
        ),
    );
    let out = run(&[
        "edit",
        "note.md",
        dir_str(&dir),
        "--set-title",
        "New",
        "--add-tag",
        "cli",
        "--set",
        "draft=true",
    ]);
    assert_eq!(stdout(&out).trim(), "updated note.md");
    let content = read(dir.path(), "note.md");
    assert!(content.starts_with("+++\n"), "{content}");
    assert!(content.contains("# keep this comment"), "{content}");
    assert!(content.contains("title = \"New\""), "{content}");
    assert!(content.contains("\"rust\""), "{content}");
    assert!(content.contains("\"cli\""), "{content}");
    assert!(content.contains("draft = true"), "{content}");
    assert!(content.contains("# Old\n\nBody.\n"), "{content}");
}

#[test]
fn edit_toggles_tasks_and_appends_body() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "tasks.md",
        "# Tasks\n\n- [ ] first\n- [x] second\n",
    );
    let toggled = run(&["edit", "tasks.md", dir_str(&dir), "--toggle-task", "0"]);
    assert_eq!(
        stdout(&toggled).trim(),
        "updated tasks.md (task 0: checked)"
    );
    let content = read(dir.path(), "tasks.md");
    assert!(content.contains("- [x] first"), "{content}");
    assert!(content.contains("- [x] second"), "{content}");

    let json = run(&[
        "edit",
        "tasks.md",
        dir_str(&dir),
        "--toggle-task",
        "0",
        "--json",
    ]);
    let summary: Value = serde_json::from_str(&stdout(&json)).unwrap();
    assert_eq!(summary["id"], "tasks.md");
    assert!(read(dir.path(), "tasks.md").contains("- [ ] first"));

    let appended = run(&["edit", "tasks.md", dir_str(&dir), "--append", "More text."]);
    assert_eq!(stdout(&appended).trim(), "updated tasks.md");
    let content = read(dir.path(), "tasks.md");
    assert!(content.contains("- [ ] first"), "{content}");
    assert!(content.trim_end().ends_with("More text."), "{content}");

    let out_of_range = mica(&["edit", "tasks.md", dir_str(&dir), "--toggle-task", "9"]);
    assert!(!out_of_range.status.success());
    assert!(
        stderr(&out_of_range).contains("out of range"),
        "stderr: {}",
        stderr(&out_of_range)
    );
}

#[test]
fn edit_adds_frontmatter_to_plain_note_and_validates_before_writing() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "plain.md", "# Plain\n\nBody.\n");
    let out = run(&[
        "edit",
        "plain.md",
        dir_str(&dir),
        "--set-title",
        "Plain",
        "--add-tag",
        "cli",
    ]);
    assert_eq!(stdout(&out).trim(), "updated plain.md");
    let content = read(dir.path(), "plain.md");
    assert!(content.starts_with("---\n"), "content: {content}");
    assert!(content.contains("title: Plain"), "{content}");
    assert!(content.contains("- cli"), "{content}");
    assert!(content.ends_with("# Plain\n\nBody.\n"), "{content}");

    write_file(dir.path(), "tasks.md", "# T\n\n- [ ] one\n");
    let before = read(dir.path(), "tasks.md");
    let partial = mica(&[
        "edit",
        "tasks.md",
        dir_str(&dir),
        "--set-title",
        "Changed",
        "--toggle-task",
        "9",
    ]);
    assert!(!partial.status.success());
    assert!(
        stderr(&partial).contains("out of range"),
        "stderr: {}",
        stderr(&partial)
    );
    assert_eq!(read(dir.path(), "tasks.md"), before);
}

#[test]
fn edit_rejects_empty_bad_set_and_malformed_frontmatter() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "note.md", "---\ntitle: Fine\n---\n\nBody.\n");

    let empty = mica(&["edit", "note.md", dir_str(&dir)]);
    assert!(!empty.status.success());
    assert!(
        stderr(&empty).contains("no edits requested"),
        "stderr: {}",
        stderr(&empty)
    );

    let bad_set = mica(&["edit", "note.md", dir_str(&dir), "--set", "novalue"]);
    assert!(!bad_set.status.success());
    assert!(
        stderr(&bad_set).contains("key=value"),
        "stderr: {}",
        stderr(&bad_set)
    );

    write_file(dir.path(), "broken.md", "---\ntitle: Broken\n");
    let broken_before = read(dir.path(), "broken.md");
    let malformed = mica(&["edit", "broken.md", dir_str(&dir), "--set-title", "X"]);
    assert!(!malformed.status.success());
    assert!(
        stderr(&malformed).contains("malformed frontmatter"),
        "stderr: {}",
        stderr(&malformed)
    );
    assert_eq!(read(dir.path(), "broken.md"), broken_before);

    let missing = mica(&["edit", "missing.md", dir_str(&dir), "--set-title", "X"]);
    assert!(!missing.status.success());
    assert!(
        stderr(&missing).contains("not found"),
        "stderr: {}",
        stderr(&missing)
    );
}

fn rename_fixture(root: &Path) {
    write_file(root, "notes/a.md", "# Alpha\n\nSee [B](b.md).\n");
    write_file(
        root,
        "notes/b.md",
        "# Beta\n\nLinks: [[a]] and [[a|Alpha Alias]].\n",
    );
    write_file(root, "root.md", "# Root\n\nSee [Alpha](notes/a.md).\n");
}

#[test]
fn rename_dry_run_reports_plan_without_touching_disk() {
    let dir = TempDir::new().unwrap();
    rename_fixture(dir.path());
    let before_a = read(dir.path(), "notes/a.md");
    let before_b = read(dir.path(), "notes/b.md");
    let before_root = read(dir.path(), "root.md");

    let json = run(&[
        "rename",
        "notes/a.md",
        "archive/renamed.md",
        dir_str(&dir),
        "--dry-run",
        "--json",
    ]);
    let plan: Value = serde_json::from_str(&stdout(&json)).unwrap();
    assert_eq!(plan["from"], "notes/a.md");
    assert_eq!(plan["to"], "archive/renamed.md");
    let edits = plan["link_edits"].as_array().unwrap();
    assert!(edits.len() >= 4, "plan: {plan}");
    assert_eq!(plan["ambiguous_blockers"], serde_json::json!([]));

    let human = run(&[
        "rename",
        "notes/a.md",
        "archive/renamed.md",
        dir_str(&dir),
        "--dry-run",
    ]);
    let text = stdout(&human);
    assert!(
        text.contains("plan: notes/a.md -> archive/renamed.md"),
        "{text}"
    );
    assert!(text.contains("link edits"), "{text}");
    assert!(text.contains("notes/b.md"), "{text}");

    assert!(dir.path().join("notes/a.md").is_file());
    assert!(!dir.path().join("archive/renamed.md").exists());
    assert_eq!(read(dir.path(), "notes/a.md"), before_a);
    assert_eq!(read(dir.path(), "notes/b.md"), before_b);
    assert_eq!(read(dir.path(), "root.md"), before_root);
}

#[test]
fn rename_moves_note_rewrites_links_and_keeps_audit_clean() {
    let dir = TempDir::new().unwrap();
    rename_fixture(dir.path());
    let out = run(&[
        "rename",
        "notes/a.md",
        "archive/renamed.md",
        dir_str(&dir),
        "--json",
    ]);
    let report: Value = serde_json::from_str(&stdout(&out)).unwrap();
    assert_eq!(report["from"], "notes/a.md");
    assert_eq!(report["to"], "archive/renamed.md");
    assert!(report["rewritten_links"].as_u64().unwrap() >= 4, "{report}");
    assert!(!report["updated_notes"].as_array().unwrap().is_empty());

    assert!(!dir.path().join("notes/a.md").exists());
    assert!(dir.path().join("archive/renamed.md").is_file());
    let beta = read(dir.path(), "notes/b.md");
    assert!(beta.contains("[[renamed]]"), "{beta}");
    assert!(beta.contains("[[renamed|Alpha Alias]]"), "{beta}");
    let root = read(dir.path(), "root.md");
    assert!(root.contains("archive/renamed.md"), "{root}");
    let moved = read(dir.path(), "archive/renamed.md");
    assert!(moved.contains("../notes/b.md"), "{moved}");

    let audit = run(&["audit", dir_str(&dir), "--json"]);
    let audit_json: Value = serde_json::from_str(&stdout(&audit)).unwrap();
    assert_eq!(audit_json["summary"]["broken_link_count"], 0);
    assert_eq!(audit_json["summary"]["ambiguous_link_count"], 0);

    let human = run(&[
        "rename",
        "archive/renamed.md",
        "archive/final.md",
        dir_str(&dir),
    ]);
    let text = stdout(&human);
    assert!(
        text.starts_with("renamed archive/renamed.md -> archive/final.md ("),
        "{text}"
    );
    assert!(text.contains("links rewritten across"), "{text}");
}

#[test]
fn rename_ambiguous_link_refuses_and_leaves_disk_untouched() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "one/dup.md", "# One\n");
    write_file(dir.path(), "two/dup.md", "# Two\n");
    write_file(dir.path(), "index.md", "# Index\n\nSee [[dup]].\n");
    let before_one = read(dir.path(), "one/dup.md");
    let before_two = read(dir.path(), "two/dup.md");
    let before_index = read(dir.path(), "index.md");

    let dry = run(&[
        "rename",
        "one/dup.md",
        "one/renamed.md",
        dir_str(&dir),
        "--dry-run",
        "--json",
    ]);
    let plan: Value = serde_json::from_str(&stdout(&dry)).unwrap();
    assert_eq!(plan["ambiguous_blockers"].as_array().unwrap().len(), 1);
    assert_eq!(plan["ambiguous_blockers"][0]["source_id"], "index.md");

    let out = mica(&["rename", "one/dup.md", "one/renamed.md", dir_str(&dir)]);
    assert_eq!(out.status.code(), Some(4));
    let err = stderr(&out);
    assert!(
        err.contains("ambiguous links block renaming one/dup.md"),
        "{err}"
    );
    assert!(err.contains("index.md -> dup"), "{err}");
    assert!(err.contains("one/dup.md"), "{err}");
    assert!(err.contains("two/dup.md"), "{err}");

    assert!(dir.path().join("one/dup.md").is_file());
    assert!(!dir.path().join("one/renamed.md").exists());
    assert_eq!(read(dir.path(), "one/dup.md"), before_one);
    assert_eq!(read(dir.path(), "two/dup.md"), before_two);
    assert_eq!(read(dir.path(), "index.md"), before_index);
}

#[test]
fn rename_rejects_existing_target_and_missing_source() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "a.md", "# A\n");
    write_file(dir.path(), "b.md", "# B\n");

    let existing = mica(&["rename", "a.md", "b.md", dir_str(&dir)]);
    assert!(!existing.status.success());
    assert!(
        stderr(&existing).contains("already exists"),
        "stderr: {}",
        stderr(&existing)
    );
    assert!(dir.path().join("a.md").is_file());
    assert_eq!(read(dir.path(), "b.md"), "# B\n");

    let missing = mica(&["rename", "nope.md", "c.md", dir_str(&dir)]);
    assert!(!missing.status.success());
    assert!(
        stderr(&missing).contains("not found"),
        "stderr: {}",
        stderr(&missing)
    );
    assert!(!dir.path().join("c.md").exists());

    let non_markdown = mica(&["rename", "a.md", "b.txt", dir_str(&dir)]);
    assert!(!non_markdown.status.success());
    assert!(
        stderr(&non_markdown).contains("must end with .md"),
        "stderr: {}",
        stderr(&non_markdown)
    );
    assert!(dir.path().join("a.md").is_file());
    assert!(!dir.path().join("b.txt").exists());
}

#[test]
fn new_and_edit_support_cover_and_icon() {
    let dir = TempDir::new().unwrap();
    let out = run(&[
        "new",
        "Covered Note",
        dir_str(&dir),
        "--cover",
        "attachments/cover.png",
        "--icon",
        "🚀",
    ]);
    assert!(stdout(&out).contains("created covered-note.md"));
    let content = read(dir.path(), "covered-note.md");
    assert!(
        content.contains("cover: attachments/cover.png"),
        "{content}"
    );
    assert!(content.contains("icon: 🚀"), "{content}");

    let edited = run(&[
        "edit",
        "covered-note.md",
        dir_str(&dir),
        "--set-cover",
        "attachments/other.png",
        "--set-icon",
        "📌",
        "--json",
    ]);
    let summary: Value = serde_json::from_str(&stdout(&edited)).unwrap();
    assert_eq!(summary["cover"], "attachments/other.png");
    assert_eq!(summary["icon"], "📌");
    assert!(summary["extra"].get("cover").is_none());
    assert!(summary["extra"].get("icon").is_none());

    let cleared = run(&[
        "edit",
        "covered-note.md",
        dir_str(&dir),
        "--set-cover",
        "",
        "--set-icon",
        "",
        "--json",
    ]);
    let summary: Value = serde_json::from_str(&stdout(&cleared)).unwrap();
    assert_eq!(summary["cover"], Value::Null);
    assert_eq!(summary["icon"], Value::Null);
    let content = read(dir.path(), "covered-note.md");
    assert!(!content.contains("cover:"), "{content}");
    assert!(!content.contains("icon:"), "{content}");
}

#[test]
fn edit_supports_expected_hash_cas() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "note.md", "# Note\n\nbody\n");
    let before = read(dir.path(), "note.md");
    let current = mica_core::VaultStore::hash_content(&before);

    let mismatch = mica(&[
        "edit",
        "note.md",
        dir_str(&dir),
        "--append",
        "blocked",
        "--expected-hash",
        "deadbeef",
    ]);
    assert_eq!(mismatch.status.code(), Some(4));
    assert!(
        stderr(&mismatch).contains(&current),
        "stderr: {}",
        stderr(&mismatch)
    );
    assert_eq!(read(dir.path(), "note.md"), before);

    run(&[
        "edit",
        "note.md",
        dir_str(&dir),
        "--append",
        "allowed",
        "--expected-hash",
        &current,
    ]);
    assert!(read(dir.path(), "note.md").contains("allowed"));
}
