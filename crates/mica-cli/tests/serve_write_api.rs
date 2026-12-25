//! HTTP integration tests for the `mica serve` write endpoints.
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

#[test]
fn create_note_returns_201_is_immediately_visible_and_rejects_conflicts() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "seed.md", "# Seed\n");
    let server = TestServer::start(dir.path());

    let (status, created) = server.post(
        "/api/notes",
        json!({
            "title": "Fresh Note",
            "path": "fresh.md",
            "tags": ["api"],
            "aliases": ["fn"],
            "format": "yaml",
            "body": "Hello from the API.",
            "date": "2024-01-02"
        }),
    );
    assert_eq!(status, 201, "created: {created}");
    assert_eq!(created["path"], "fresh.md");
    assert_eq!(created["title"], "Fresh Note");
    assert_eq!(created["tags"], json!(["api"]));
    assert_eq!(created["aliases"], json!(["fn"]));

    let notes = server.json("/api/notes");
    assert!(
        notes
            .as_array()
            .unwrap()
            .iter()
            .any(|note| note["path"] == "fresh.md")
    );
    let detail = server.json("/api/note/fresh.md");
    assert!(
        detail["content"]
            .as_str()
            .unwrap()
            .contains("Hello from the API.")
    );
    let on_disk = read(dir.path(), "fresh.md");
    assert!(on_disk.contains("title: Fresh Note"), "{on_disk}");
    assert!(on_disk.contains("Hello from the API."), "{on_disk}");

    let (status, conflict) =
        server.post("/api/notes", json!({"title": "Again", "path": "fresh.md"}));
    assert_eq!(status, 409, "conflict: {conflict}");
    assert_eq!(read(dir.path(), "fresh.md"), on_disk);

    let (status, _) = server.post(
        "/api/notes",
        json!({"title": "Bad Path", "path": "notes/bad.txt"}),
    );
    assert_eq!(status, 400);
    let (status, _) = server.post(
        "/api/notes",
        json!({"title": "Escape", "path": "../escape.md"}),
    );
    assert_eq!(status, 400);
    let (status, _) = server.post(
        "/api/notes",
        json!({"title": "Bad Format", "path": "bad.md", "format": "xml"}),
    );
    assert_eq!(status, 400);
    assert!(!dir.path().join("bad.md").exists());
    assert!(!dir.path().join("../escape.md").exists());

    let (status, missing_title) = server.post("/api/notes", json!({"path": "no-title.md"}));
    assert_eq!(status, 400, "missing title: {missing_title}");
    assert!(!dir.path().join("no-title.md").exists());

    let (status, upper) = server.post("/api/notes", json!({"title": "Upper", "path": "upper.MD"}));
    assert_eq!(status, 201, "uppercase .MD: {upper}");
    let (status, patched) = server.patch("/api/note/upper.MD", json!({"append": "tail"}));
    assert_eq!(status, 200, "uppercase PATCH: {patched}");
    assert!(read(dir.path(), "upper.MD").contains("tail"));
}

#[test]
fn patch_note_updates_toml_preserving_comments_and_guards_partial_writes() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "toml.md",
        concat!(
            "+++\n",
            "# keep this comment\n",
            "title = \"Toml Note\"\n",
            "tags = [\"old\"]\n",
            "+++\n\n",
            "# Toml Note\n\n",
            "- [ ] First task\n",
            "- [x] Second task\n\n",
            "Body tail.\n",
        ),
    );
    write_file(
        dir.path(),
        "guard.md",
        "---\ntitle: Guard\n---\n\n# Guard\n\n- [ ] only\n",
    );
    write_file(dir.path(), "broken.md", "---\ntitle: Broken\n");
    let server = TestServer::start(dir.path());

    let (status, detail) = server.patch(
        "/api/note/toml.md",
        json!({
            "frontmatter": {
                "add_tags": ["new"],
                "set_extra": {"priority": 3}
            },
            "toggle_task": {"index": 0},
            "append": "Appended from PATCH."
        }),
    );
    assert_eq!(status, 200, "patch: {detail}");
    assert_eq!(detail["path"], "toml.md");
    assert!(detail["tags"].as_array().unwrap().contains(&json!("new")));
    assert!(detail["tags"].as_array().unwrap().contains(&json!("old")));
    assert_eq!(detail["tasks"][0]["checked"], true);
    assert_eq!(detail["tasks"][1]["checked"], true);
    assert!(
        detail["content"]
            .as_str()
            .unwrap()
            .contains("Appended from PATCH.")
    );
    let on_disk = read(dir.path(), "toml.md");
    assert!(on_disk.starts_with("+++\n"), "{on_disk}");
    assert!(on_disk.contains("# keep this comment"), "{on_disk}");
    assert!(on_disk.contains("\"new\""), "{on_disk}");
    assert!(on_disk.contains("priority = 3"), "{on_disk}");
    assert!(on_disk.contains("- [x] First task"), "{on_disk}");
    assert!(on_disk.contains("Appended from PATCH."), "{on_disk}");

    let (status, _) = server.patch("/api/note/toml.md", json!({}));
    assert_eq!(status, 400);
    let (status, _) = server.patch("/api/note/toml.md", json!({"append": ""}));
    assert_eq!(status, 400);

    let guard_before = read(dir.path(), "guard.md");
    let (status, body) = server.patch(
        "/api/note/guard.md",
        json!({
            "frontmatter": {"title": "Changed"},
            "toggle_task": {"index": 9},
            "append": "should not land"
        }),
    );
    assert_eq!(status, 400, "out of range: {body}");
    assert_eq!(read(dir.path(), "guard.md"), guard_before);
    assert!(!guard_before.contains("Changed"));

    let broken_before = read(dir.path(), "broken.md");
    let (status, body) = server.patch(
        "/api/note/broken.md",
        json!({"frontmatter": {"title": "X"}}),
    );
    assert_eq!(status, 400, "malformed: {body}");
    assert_eq!(read(dir.path(), "broken.md"), broken_before);

    let (status, _) = server.patch("/api/note/missing.md", json!({"append": "text"}));
    assert_eq!(status, 404);
    let (status, _) = server.patch("/api/note/missing.md", json!({"toggle_task": {"index": 0}}));
    assert_eq!(status, 404);
    let (status, _) = server.patch("/api/note/plain.txt", json!({"append": "x"}));
    assert_eq!(status, 400);
}

#[test]
fn rename_plans_dry_run_executes_and_rewrites_links() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "rust.md", "# Rust Ownership\n\nOwnership.\n");
    write_file(
        dir.path(),
        "graph.md",
        "# 知识图谱\n\nSee [[rust|Rust 笔记]] for details.\n",
    );
    let server = TestServer::start(dir.path());
    let rust_before = read(dir.path(), "rust.md");
    let graph_before = read(dir.path(), "graph.md");

    let (status, plan) = server.post(
        "/api/rename",
        json!({"from": "rust.md", "to": "rust-lang.md", "dry_run": true}),
    );
    assert_eq!(status, 200, "plan: {plan}");
    assert_eq!(plan["from"], "rust.md");
    assert_eq!(plan["to"], "rust-lang.md");
    let edits = plan["link_edits"].as_array().unwrap();
    assert_eq!(edits.len(), 1);
    assert_eq!(edits[0]["source_id"], "graph.md");
    assert_eq!(edits[0]["old_target"], "rust");
    assert_eq!(edits[0]["new_target"], "rust-lang");
    assert!(plan["ambiguous_blockers"].as_array().unwrap().is_empty());
    assert_eq!(read(dir.path(), "rust.md"), rust_before);
    assert_eq!(read(dir.path(), "graph.md"), graph_before);
    assert!(!dir.path().join("rust-lang.md").exists());

    let (status, report) = server.post(
        "/api/rename",
        json!({"from": "rust.md", "to": "rust-lang.md"}),
    );
    assert_eq!(status, 200, "report: {report}");
    assert_eq!(report["from"], "rust.md");
    assert_eq!(report["to"], "rust-lang.md");
    assert_eq!(report["rewritten_links"], 1);
    assert_eq!(report["updated_notes"], json!(["graph.md"]));
    assert!(!dir.path().join("rust.md").exists());
    assert!(dir.path().join("rust-lang.md").exists());
    assert!(read(dir.path(), "graph.md").contains("[[rust-lang|Rust 笔记]]"));

    let audit = server.json("/api/audit");
    assert_eq!(audit["summary"]["broken_link_count"], 0);
    assert_eq!(audit["summary"]["ambiguous_link_count"], 0);

    let target_before = read(dir.path(), "rust-lang.md");
    let graph_before = read(dir.path(), "graph.md");
    let (status, body) = server.post(
        "/api/rename",
        json!({"from": "graph.md", "to": "rust-lang.md"}),
    );
    assert_eq!(status, 409, "existing target: {body}");
    assert!(dir.path().join("graph.md").exists());
    assert_eq!(read(dir.path(), "rust-lang.md"), target_before);
    assert_eq!(read(dir.path(), "graph.md"), graph_before);

    let (status, upper) = server.post(
        "/api/rename",
        json!({"from": "graph.md", "to": "moved.MD", "dry_run": true}),
    );
    assert_eq!(status, 200, "uppercase .MD rename: {upper}");
    let (status, missing) =
        server.post("/api/rename", json!({"from": "missing.md", "to": "new.md"}));
    assert_eq!(status, 404, "missing source: {missing}");
    let (status, _) = server.post(
        "/api/rename",
        json!({"from": "graph.md", "to": "graph.txt"}),
    );
    assert_eq!(status, 400);
}

#[test]
fn rename_refuses_ambiguous_links_with_409_and_no_disk_changes() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "a/dup.md", "# Dup A\n");
    write_file(dir.path(), "b/dup.md", "# Dup B\n");
    write_file(dir.path(), "source.md", "# Source\n\n[[dup]]\n");
    let server = TestServer::start(dir.path());
    let source_before = read(dir.path(), "source.md");

    let (status, plan) = server.post(
        "/api/rename",
        json!({"from": "a/dup.md", "to": "a/renamed.md", "dry_run": true}),
    );
    assert_eq!(status, 200, "plan: {plan}");
    assert_eq!(plan["ambiguous_blockers"].as_array().unwrap().len(), 1);

    let (status, body) = server.post(
        "/api/rename",
        json!({"from": "a/dup.md", "to": "a/renamed.md"}),
    );
    assert_eq!(status, 409, "conflict: {body}");
    assert!(dir.path().join("a/dup.md").exists());
    assert!(!dir.path().join("a/renamed.md").exists());
    assert_eq!(read(dir.path(), "source.md"), source_before);
    assert!(dir.path().join("b/dup.md").exists());
}

#[test]
fn patch_supports_optional_expected_hash_cas() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "note.md", "# Note\n\nbody\n");
    let server = TestServer::start(dir.path());
    let detail = server.json("/api/note/note.md");
    let original_hash = detail["content_hash"].as_str().unwrap().to_owned();
    assert_eq!(original_hash.len(), 64, "hash: {original_hash}");
    let before = read(dir.path(), "note.md");

    let (status, body) = server.patch(
        "/api/note/note.md",
        json!({"append": "blocked", "expected_hash": "deadbeef"}),
    );
    assert_eq!(status, 409, "mismatch: {body}");
    let text = body.as_str().unwrap_or_default();
    assert!(text.contains(&original_hash), "body: {text}");
    assert_eq!(read(dir.path(), "note.md"), before);

    let (status, updated) = server.patch(
        "/api/note/note.md",
        json!({"append": "allowed", "expected_hash": original_hash}),
    );
    assert_eq!(status, 200, "match: {updated}");
    assert!(updated["content"].as_str().unwrap().contains("allowed"));
    let new_hash = updated["content_hash"].as_str().unwrap();
    assert_ne!(new_hash, original_hash);
    assert!(read(dir.path(), "note.md").contains("allowed"));

    let (status, _) = server.patch("/api/note/note.md", json!({"append": "legacy"}));
    assert_eq!(status, 200);
}

#[test]
fn write_dtos_reject_unknown_fields() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "a.md", "# A\n");
    let server = TestServer::start(dir.path());

    let (status, body) = server.post(
        "/api/rename",
        json!({"from": "a.md", "to": "b.md", "dryrun": true}),
    );
    assert_eq!(status, 400, "dryrun typo: {body}");
    assert!(dir.path().join("a.md").is_file());
    assert!(!dir.path().join("b.md").exists());

    let (status, _) = server.post(
        "/api/notes",
        json!({"title": "X", "path": "x.md", "bogus": true}),
    );
    assert_eq!(status, 400);
    assert!(!dir.path().join("x.md").exists());

    let (status, _) = server.patch("/api/note/a.md", json!({"bogus": true}));
    assert_eq!(status, 400);
    let (status, _) = server.patch(
        "/api/note/a.md",
        json!({"frontmatter": {"covr": "Assets/x.png"}}),
    );
    assert_eq!(status, 400);
    let (status, _) = server.patch(
        "/api/note/a.md",
        json!({"toggle_task": {"index": 0, "bogus": true}}),
    );
    assert_eq!(status, 400);
}

#[test]
fn yaml_patch_preserves_comments_and_warns_on_complex_fallback() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "comments.md",
        "---\n# top\ntitle: Old\ntags: [a]\n# keep\ncustom: yes\n---\nBody\n",
    );
    write_file(
        dir.path(),
        "complex.md",
        "---\ntitle: Old\nmeta:\n  nested: true\n---\nBody\n",
    );
    let server = TestServer::start(dir.path());

    let (status, detail) = server.patch(
        "/api/note/comments.md",
        json!({"frontmatter": {"add_tags": ["b"], "remove_tags": ["a"]}}),
    );
    assert_eq!(status, 200, "{detail}");
    assert!(detail.get("warning").is_none(), "{detail}");
    let content = read(dir.path(), "comments.md");
    assert!(content.contains("# top"), "{content}");
    assert!(content.contains("# keep"), "{content}");
    assert!(content.contains("custom: yes"), "{content}");
    assert!(content.contains("tags: [\"b\"]"), "{content}");

    let (status, detail) = server.patch(
        "/api/note/complex.md",
        json!({"frontmatter": {"title": "New"}}),
    );
    assert_eq!(status, 200, "{detail}");
    assert!(
        detail["warning"]
            .as_str()
            .is_some_and(|warning| warning.contains("rewrote entire block")),
        "{detail}"
    );
    assert!(read(dir.path(), "complex.md").contains("title: New"));
}

#[test]
fn summary_dto_includes_extra_and_format_none_rejects_metadata() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "seed.md", "# Seed\n");
    let server = TestServer::start(dir.path());
    let (status, detail) = server.patch(
        "/api/note/seed.md",
        json!({"frontmatter": {"set_extra": {"priority": 3}}}),
    );
    assert_eq!(status, 200, "{detail}");
    let notes = server.json("/api/notes");
    let seed = notes
        .as_array()
        .unwrap()
        .iter()
        .find(|note| note["path"] == "seed.md")
        .unwrap();
    assert_eq!(seed["extra"]["priority"], 3, "{seed}");

    let (status, _) = server.post(
        "/api/notes",
        json!({"title": "Plain", "path": "plain.md", "format": "none", "tags": ["x"]}),
    );
    assert_eq!(status, 400);
    let (status, _) = server.post(
        "/api/notes",
        json!({"title": "Plain", "path": "plain.md", "format": "none", "cover": "Assets/c.png"}),
    );
    assert_eq!(status, 400);
    let (status, created) = server.post(
        "/api/notes",
        json!({"title": "Plain", "path": "plain.md", "format": "none", "body": "Text"}),
    );
    assert_eq!(status, 201, "{created}");
}

#[test]
fn patch_body_replaces_body_while_preserving_frontmatter_and_checks_cas() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "note.md",
        "---\ntitle: Note\ntags: [keep]\n---\n\nOld body.\n",
    );
    let server = TestServer::start(dir.path());
    let detail = server.json("/api/note/note.md");
    let hash = detail["content_hash"].as_str().unwrap().to_owned();

    let (status, updated) = server.patch(
        "/api/note/note.md",
        json!({
            "frontmatter": {"title": "Updated"},
            "body": "# Heading\n\nNew body.\n",
            "expected_hash": hash
        }),
    );
    assert_eq!(status, 200, "{updated}");
    let content = updated["content"].as_str().unwrap();
    assert!(content.contains("title: Updated"), "{content}");
    assert!(content.contains("tags: [keep]"), "{content}");
    assert!(content.contains("# Heading\n\nNew body."), "{content}");
    assert!(!content.contains("Old body."), "{content}");
    assert_eq!(read(dir.path(), "note.md"), content);

    let (status, conflict) = server.patch(
        "/api/note/note.md",
        json!({"body": "Stale overwrite", "expected_hash": hash}),
    );
    assert_eq!(status, 409, "{conflict}");
    assert!(read(dir.path(), "note.md").contains("New body."));

    let (status, _) = server.patch("/api/note/note.md", json!({}));
    assert_eq!(status, 400);
}
