//! Tests for frontmatter extra semantics, case normalization and YAML line patching.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::collections::BTreeMap;

use mica_core::{
    FrontmatterFormat, FrontmatterPatch, MicaError, NoteId, extract_frontmatter, update_frontmatter,
};
use serde_json::json;

fn note_id(raw: &str) -> NoteId {
    NoteId::new(raw).unwrap()
}

fn assert_invalid<T: std::fmt::Debug>(result: Result<T, MicaError>) {
    assert!(
        matches!(result, Err(MicaError::InvalidOperation(_))),
        "expected InvalidOperation, got {result:?}"
    );
}

#[test]
fn extra_known_keys_rejected_and_null_vs_empty_consistent() {
    use mica_core::{PatchField, parse_note};
    let id = note_id("notes/case.md");
    let content = "---\nCover: Assets/c.png\nIcon: 🚀\nCustom: keep\n---\nBody\n";
    let fm = extract_frontmatter(content).frontmatter;
    assert_eq!(fm.cover.as_deref(), Some("Assets/c.png"));
    assert_eq!(fm.icon.as_deref(), Some("🚀"));
    assert!(!fm.extra.contains_key("Cover"));

    for (set_key, unset_key) in [("cover", None), ("Title", None), ("tags", None)] {
        let mut set_extra = BTreeMap::new();
        set_extra.insert(set_key.to_string(), json!("x"));
        let patch = FrontmatterPatch {
            set_extra,
            ..FrontmatterPatch::default()
        };
        assert_invalid(update_frontmatter(
            &id,
            content,
            &patch,
            FrontmatterFormat::Yaml,
        ));
        let patch = FrontmatterPatch {
            unset_extra: vec![unset_key.unwrap_or(set_key).to_string()],
            ..FrontmatterPatch::default()
        };
        assert_invalid(update_frontmatter(
            &id,
            content,
            &patch,
            FrontmatterFormat::Yaml,
        ));
    }

    let deleted = FrontmatterPatch {
        cover: PatchField::Delete,
        ..FrontmatterPatch::default()
    };
    let out = update_frontmatter(&id, content, &deleted, FrontmatterFormat::Yaml).unwrap();
    assert!(!out.to_ascii_lowercase().contains("cover:"), "{out}");
    assert!(!out.contains("Cover:"), "{out}");
    assert!(out.contains("Custom: keep"), "{out}");

    let empty_cover = FrontmatterPatch {
        cover: PatchField::Set(String::new()),
        ..FrontmatterPatch::default()
    };
    let out = update_frontmatter(&id, content, &empty_cover, FrontmatterFormat::Yaml).unwrap();
    let parsed = parse_note(id.clone(), &out, None);
    assert_eq!(parsed.frontmatter.cover.as_deref(), Some(""), "{out}");
    assert!(!out.contains("Cover:"), "{out}");

    let no_fm = "# Body\n";
    let mut null_extra = BTreeMap::new();
    null_extra.insert("x".to_string(), serde_json::Value::Null);
    let patch = FrontmatterPatch {
        set_extra: null_extra,
        ..FrontmatterPatch::default()
    };
    assert_eq!(
        update_frontmatter(&id, no_fm, &patch, FrontmatterFormat::Yaml).unwrap(),
        no_fm
    );
    let mut empty_extra = BTreeMap::new();
    empty_extra.insert("x".to_string(), json!(""));
    let patch = FrontmatterPatch {
        set_extra: empty_extra,
        ..FrontmatterPatch::default()
    };
    let out = update_frontmatter(&id, no_fm, &patch, FrontmatterFormat::Yaml).unwrap();
    let parsed = parse_note(id.clone(), &out, None);
    assert_eq!(parsed.frontmatter.extra.get("x"), Some(&json!("")));
    let mut delete_extra = BTreeMap::new();
    delete_extra.insert("x".to_string(), serde_json::Value::Null);
    let patch = FrontmatterPatch {
        set_extra: delete_extra,
        ..FrontmatterPatch::default()
    };
    let out2 = update_frontmatter(&id, &out, &patch, FrontmatterFormat::Yaml).unwrap();
    let parsed = parse_note(id, &out2, None);
    assert!(!parsed.frontmatter.extra.contains_key("x"));
}

#[test]
fn yaml_line_patch_preserves_comments_and_other_lines() {
    let id = note_id("notes/comments.md");
    let content = concat!(
        "---\n",
        "# top comment\n",
        "title: Old\n",
        "tags: [a]\n",
        "# keep this comment\n",
        "custom: yes\n",
        "---\n",
        "Body\n",
    );
    let patch = FrontmatterPatch {
        add_tags: vec!["b".to_string()],
        remove_tags: vec!["a".to_string()],
        ..FrontmatterPatch::default()
    };
    let out = update_frontmatter(&id, content, &patch, FrontmatterFormat::Yaml).unwrap();
    assert!(out.contains("# top comment"), "{out}");
    assert!(out.contains("# keep this comment"), "{out}");
    assert!(out.contains("custom: yes"), "{out}");
    assert!(out.contains("title: Old"), "{out}");
    assert!(out.contains("tags: [\"b\"]"), "{out}");
}
