//! Public-API tests for vault-wide tag operations and `#tag` search mode.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;
use std::path::Path;

use mica_core::{
    MicaError, NoteFilter, VaultConfig, VaultIndex, VaultStore, delete_tag, list_tags, merge_tags,
    normalize_tag_name, plan_delete_tag, plan_merge_tags, plan_rename_tag, rename_tag,
    search_by_tag,
};
use tempfile::TempDir;

fn write_file(root: &Path, rel: &str, content: &str) {
    let path = root.join(rel);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(path, content).unwrap();
}

fn setup() -> (TempDir, VaultStore, VaultIndex) {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(
        root,
        "yaml.md",
        concat!(
            "---\n",
            "title: YAML Note\n",
            "tags: [rust, keep]\n",
            "---\n\n",
            "# YAML Note\n\n",
            "Body with #rust and #rust/async.\n\n",
            "Inline code `#rust` stays.\n",
            "Escaped \\#rust stays.\n",
            "```sh\n",
            "echo #rust\n",
            "```\n",
        ),
    );
    write_file(
        root,
        "toml.md",
        concat!(
            "+++\n",
            "title = \"Toml Note\"\n",
            "tags = [\"rust\"]\n",
            "+++\n\n",
            "# Toml Note\n\n",
            "Toml body #rust.\n",
        ),
    );
    write_file(
        root,
        "plain.md",
        "# Plain Note\n\nNo frontmatter here, just #rust.\n",
    );
    write_file(
        root,
        "merged.md",
        "---\ntitle: Merged\ntags: [alpha, beta, gamma]\n---\n\n# Merged\n\n#alpha #beta #gamma\n",
    );
    write_file(
        root,
        "dup.md",
        "---\ntitle: Dup\ntags: [alpha, gamma]\n---\n\n# Dup\n\nBody #alpha.\n",
    );
    write_file(
        root,
        "nested.md",
        "---\ntitle: Nested\ntags: [rust/async, keep]\n---\n\n# Nested\n\nNested #rust/async tag.\n",
    );
    write_file(
        root,
        "prefix.md",
        "---\ntitle: Prefix\ntags: [rustacean]\n---\n\n# Prefix\n\nBody #rustacean.\n",
    );
    write_file(
        root,
        "python.md",
        "---\ntitle: Python\ntags: [python]\n---\n\n# Python\n\nBody #python.\n",
    );
    write_file(root, "untagged.md", "# Untagged\n\nNo tags at all.\n");
    let config = VaultConfig::default();
    let store = VaultStore::new(root, &config).unwrap();
    let (index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    (dir, store, index)
}

#[test]
fn normalize_tag_name_strips_hash_preserves_case_and_rejects_invalid() {
    assert_eq!(normalize_tag_name("  #Rust ").unwrap(), "Rust");
    assert_eq!(normalize_tag_name("rust/async").unwrap(), "rust/async");
    assert_eq!(normalize_tag_name("a-b_c").unwrap(), "a-b_c");
    for bad in [
        "", "#", "  ", "/rust", "rust/", "12345", "bad tag", "a.b", "a#b",
    ] {
        assert!(
            normalize_tag_name(bad).is_err(),
            "expected error for {bad:?}"
        );
    }
}

#[test]
fn rename_tag_updates_yaml_toml_and_inline_without_touching_code() {
    let (dir, store, mut index) = setup();
    let config = VaultConfig::default();
    let root = dir.path();

    let plan = plan_rename_tag(&index, &store, "#rust", "systems").unwrap();
    assert_eq!(plan.op, "rename");
    assert_eq!(plan.from, vec!["rust".to_string()]);
    assert_eq!(plan.to.as_deref(), Some("systems"));
    let ids: Vec<&str> = plan
        .affected_notes
        .iter()
        .map(|note| note.note_id.as_str())
        .collect();
    assert_eq!(ids, vec!["plain.md", "toml.md", "yaml.md"]);
    let yaml_summary = plan
        .affected_notes
        .iter()
        .find(|note| note.note_id.as_str() == "yaml.md")
        .unwrap();
    assert!(yaml_summary.frontmatter_changed);
    assert_eq!(yaml_summary.inline_edits, 1);
    assert_eq!(
        fs::read_to_string(root.join("yaml.md")).unwrap(),
        concat!(
            "---\n",
            "title: YAML Note\n",
            "tags: [rust, keep]\n",
            "---\n\n",
            "# YAML Note\n\n",
            "Body with #rust and #rust/async.\n\n",
            "Inline code `#rust` stays.\n",
            "Escaped \\#rust stays.\n",
            "```sh\n",
            "echo #rust\n",
            "```\n",
        )
    );

    let report = rename_tag(&store, &mut index, &config, "rust", "systems").unwrap();
    assert_eq!(report.op, "rename");
    assert_eq!(report.updated_notes.len(), 3);
    assert_eq!(report.frontmatter_updates, 2);
    assert_eq!(report.inline_updates, 3);

    let yaml = fs::read_to_string(root.join("yaml.md")).unwrap();
    assert!(yaml.starts_with("---\n"), "{yaml}");
    assert!(yaml.contains("systems"), "{yaml}");
    assert!(
        yaml.contains("Body with #systems and #rust/async."),
        "{yaml}"
    );
    assert!(yaml.contains("Inline code `#rust` stays."), "{yaml}");
    assert!(yaml.contains("Escaped \\#rust stays."), "{yaml}");
    assert!(yaml.contains("echo #rust"), "{yaml}");

    let toml = fs::read_to_string(root.join("toml.md")).unwrap();
    assert!(toml.starts_with("+++\n"), "{toml}");
    assert!(toml.contains("tags = [\"systems\"]"), "{toml}");
    assert!(toml.contains("Toml body #systems."), "{toml}");

    let plain = fs::read_to_string(root.join("plain.md")).unwrap();
    assert!(!plain.starts_with("---"), "{plain}");
    assert!(plain.contains("just #systems."), "{plain}");

    let tags = list_tags(&index).unwrap();
    let systems = tags.iter().find(|entry| entry.tag == "systems").unwrap();
    assert_eq!(systems.count, 3);
    assert!(tags.iter().all(|entry| entry.tag != "rust"));
    let keep = tags.iter().find(|entry| entry.tag == "keep").unwrap();
    assert_eq!(keep.count, 2);
}

#[test]
fn merge_tags_merges_sources_and_deduplicates_frontmatter() {
    let (dir, store, mut index) = setup();
    let config = VaultConfig::default();
    let sources = vec!["alpha".to_string(), "beta".to_string()];

    let plan = plan_merge_tags(&index, &store, &sources, "gamma").unwrap();
    assert_eq!(plan.op, "merge");
    assert_eq!(plan.from, vec!["alpha".to_string(), "beta".to_string()]);
    assert_eq!(plan.to.as_deref(), Some("gamma"));
    assert_eq!(plan.affected_notes.len(), 2);

    let report = merge_tags(&store, &mut index, &config, &sources, "gamma").unwrap();
    assert_eq!(report.op, "merge");
    assert_eq!(report.updated_notes.len(), 2);
    assert_eq!(report.frontmatter_updates, 2);
    assert_eq!(report.inline_updates, 3);

    let merged = fs::read_to_string(dir.path().join("merged.md")).unwrap();
    assert_eq!(merged.matches("gamma").count(), 4, "{merged}");
    assert!(!merged.contains("alpha"), "{merged}");
    assert!(!merged.contains("beta"), "{merged}");
    assert!(merged.contains("#gamma #gamma #gamma"), "{merged}");

    let dup = fs::read_to_string(dir.path().join("dup.md")).unwrap();
    assert!(!dup.contains("alpha"), "{dup}");
    assert_eq!(dup.matches("gamma").count(), 2, "{dup}");

    let tags = list_tags(&index).unwrap();
    let gamma = tags.iter().find(|entry| entry.tag == "gamma").unwrap();
    assert_eq!(gamma.count, 2);
    assert!(tags.iter().all(|entry| entry.tag != "alpha"));
    assert!(tags.iter().all(|entry| entry.tag != "beta"));

    assert!(merge_tags(&store, &mut index, &config, &[], "gamma").is_err());
}

#[test]
fn delete_tag_removes_frontmatter_and_inline_without_extra_spaces_or_new_blocks() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(
        root,
        "yaml.md",
        concat!(
            "---\n",
            "title: YAML Note\n",
            "tags: [old, keep]\n",
            "---\n\n",
            "Start #old end\n",
            "Line #old\n",
            "```\n",
            "#old in code\n",
            "```\n",
        ),
    );
    write_file(
        root,
        "plain.md",
        "# Plain\n\nKeep this #old and `#old` and \\#old.\n",
    );
    let config = VaultConfig::default();
    let store = VaultStore::new(root, &config).unwrap();
    let (mut index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();

    let plan = plan_delete_tag(&index, &store, "#old").unwrap();
    assert_eq!(plan.op, "delete");
    assert_eq!(plan.from, vec!["old".to_string()]);
    assert!(plan.to.is_none());
    assert_eq!(plan.affected_notes.len(), 2);

    let report = delete_tag(&store, &mut index, &config, "old").unwrap();
    assert_eq!(report.updated_notes.len(), 2);
    assert_eq!(report.frontmatter_updates, 1);
    assert_eq!(report.inline_updates, 3);

    let yaml = fs::read_to_string(root.join("yaml.md")).unwrap();
    assert!(yaml.contains("keep"), "{yaml}");
    assert!(!yaml.contains("- old"), "{yaml}");
    assert!(yaml.contains("Start end\n"), "{yaml}");
    assert!(yaml.contains("Line\n"), "{yaml}");
    assert!(yaml.contains("#old in code"), "{yaml}");
    assert!(!yaml.contains("  end"), "{yaml}");

    let plain = fs::read_to_string(root.join("plain.md")).unwrap();
    assert!(!plain.starts_with("---"), "{plain}");
    assert!(
        plain.contains("Keep this and `#old` and \\#old."),
        "{plain}"
    );
    assert!(!plain.contains("  and"), "{plain}");

    let tags = list_tags(&index).unwrap();
    assert!(tags.iter().all(|entry| entry.tag != "old"));
    assert!(tags.iter().any(|entry| entry.tag == "keep"));
}

#[test]
fn search_by_tag_matches_exact_child_prefix_and_respects_filter_and_limit() {
    let (_dir, _store, index) = setup();

    let exact = search_by_tag(&index, "#rust", &NoteFilter::default(), 20).unwrap();
    let exact_ids: Vec<&str> = exact.iter().map(|hit| hit.note.id.as_str()).collect();
    assert_eq!(
        exact_ids,
        vec!["plain.md", "toml.md", "yaml.md", "nested.md", "prefix.md"]
    );
    assert_eq!(exact[0].score, 2.0);
    assert_eq!(exact[2].score, 2.0);
    assert_eq!(exact[3].score, 1.0);
    assert_eq!(exact[4].score, 1.0);

    let nested_exact = search_by_tag(&index, "#rust/async", &NoteFilter::default(), 20).unwrap();
    assert_eq!(nested_exact[0].note.id.as_str(), "nested.md");
    assert_eq!(nested_exact[0].score, 2.0);
    assert!(nested_exact[0].snippet.is_none());

    let all = search_by_tag(&index, "#", &NoteFilter::default(), 50).unwrap();
    assert!(all.iter().all(|hit| hit.score == 1.0));
    assert!(all.iter().all(|hit| hit.note.id.as_str() != "untagged.md"));
    assert_eq!(all.len(), 8);

    let filter = NoteFilter {
        tags_all: vec!["rust".to_string()],
        ..NoteFilter::default()
    };
    let filtered = search_by_tag(&index, "#", &filter, 50).unwrap();
    let filtered_ids: Vec<&str> = filtered.iter().map(|hit| hit.note.id.as_str()).collect();
    assert_eq!(filtered_ids, vec!["plain.md", "toml.md", "yaml.md"]);

    let limited = search_by_tag(&index, "#rust", &NoteFilter::default(), 2).unwrap();
    assert_eq!(limited.len(), 2);
    assert_eq!(
        search_by_tag(&index, "#rust", &NoteFilter::default(), 0)
            .unwrap()
            .len(),
        0
    );
    let raw_without_hash = search_by_tag(&index, "rust", &NoteFilter::default(), 20).unwrap();
    assert_eq!(raw_without_hash.len(), exact.len());
    assert!(raw_without_hash.iter().any(|hit| hit.score == 2.0));
}

#[cfg(unix)]
#[test]
fn tag_op_failure_leaves_all_notes_untouched_and_no_temp_files() {
    use std::os::unix::fs::PermissionsExt;

    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "one/a.md", "---\ntags: [old]\n---\n# A\n\n#old\n");
    write_file(root, "two/b.md", "---\ntags: [old]\n---\n# B\n\n#old\n");
    let config = VaultConfig::default();
    let store = VaultStore::new(root, &config).unwrap();
    let (mut index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    let locked = root.join("two");
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o555)).unwrap();
    let a_before = fs::read_to_string(root.join("one/a.md")).unwrap();
    let b_before = fs::read_to_string(root.join("two/b.md")).unwrap();

    let err = rename_tag(&store, &mut index, &config, "old", "new").unwrap_err();
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
    assert!(matches!(err, MicaError::Io { .. }), "{err}");
    assert_eq!(fs::read_to_string(root.join("one/a.md")).unwrap(), a_before);
    assert_eq!(fs::read_to_string(root.join("two/b.md")).unwrap(), b_before);
    assert_eq!(fs::read_dir(root.join("one")).unwrap().count(), 1);
    assert_eq!(fs::read_dir(root.join("two")).unwrap().count(), 1);
}
