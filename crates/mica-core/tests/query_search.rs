//! Public-API tests for structured filtering, FTS search and fuzzy matching.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;
use std::path::Path;

use mica_core::{
    FrontmatterFormat, FrontmatterPredicate, NoteFilter, NoteId, NoteSort, TokenizerKind,
    VaultConfig, VaultIndex, VaultStore, fuzzy_find, get_note, list_notes, search_notes,
};
use serde_json::json;
use tempfile::TempDir;

const ALPHA: &str = "\
---
title: Alpha Guide
tags: [rust, fts]
aliases: [a1, first]
created: 2024-01-01
updated: 2024-03-01
category: docs
status: draft
labels: [RustLang, \"索引\"]
numbered: 42
---
# Alpha Guide

Alpha body. sharedterm 知识图谱 is great. inline #extra tag

- [x] done
- [ ] open
";

const BETA: &str = "\
---
title: Beta Notes
tags: [rust]
aliases: [b1]
created: 2024-02-01
updated: 2024-04-01
category: journal
---
# Beta

sharedterm beta body only, no tasks here.
";

const GAMMA: &str = "\
---
title: Gamma Title
created: 2023-12-01
updated: 2024-01-10
---
# Gamma Title

Gamma text with 索引架构 discussion.
";

const UNICODE: &str = "\
---
title: Unicode Note
created: 2023-11-01
updated: 2024-01-20
---
# Unicode Note

Nothing special, just plain text.
";

const AARDVARK: &str = "\
---
title: Zeta Findings
aliases: [zz]
created: 2023-05-05
updated: 2024-02-15
---
# Zeta Findings

Short summary note.
";

fn write_file(root: &Path, rel: &str, content: &str) {
    let path = root.join(rel);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(path, content).unwrap();
}

fn setup(tokenizer: TokenizerKind) -> (TempDir, VaultStore, VaultIndex) {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "alpha.md", ALPHA);
    write_file(root, "beta.md", BETA);
    write_file(root, "aardvark.md", AARDVARK);
    write_file(root, "dir/gamma.md", GAMMA);
    write_file(root, "dir/sub/unicode.md", UNICODE);
    let store = VaultStore::new(root, &VaultConfig::default()).unwrap();
    let (index, _) = VaultIndex::build(&store, tokenizer).unwrap();
    (dir, store, index)
}

fn ids(notes: &[mica_core::NoteSummary]) -> Vec<String> {
    notes
        .iter()
        .map(|note| note.id.as_str().to_owned())
        .collect()
}

fn note_id(raw: &str) -> NoteId {
    NoteId::new(raw).unwrap()
}

#[test]
fn list_notes_filters_tags_path_tasks_and_dates() {
    let (_dir, _store, index) = setup(TokenizerKind::CjkBigram);
    let all = ids(&list_notes(&index, &NoteFilter::default()).unwrap());
    assert_eq!(
        all,
        vec![
            "aardvark.md",
            "alpha.md",
            "beta.md",
            "dir/gamma.md",
            "dir/sub/unicode.md"
        ]
    );

    let tags_all = NoteFilter {
        tags_all: vec!["rust".into(), "fts".into()],
        ..NoteFilter::default()
    };
    assert_eq!(
        ids(&list_notes(&index, &tags_all).unwrap()),
        vec!["alpha.md"]
    );

    let tags_any = NoteFilter {
        tags_any: vec!["fts".into()],
        ..NoteFilter::default()
    };
    assert_eq!(
        ids(&list_notes(&index, &tags_any).unwrap()),
        vec!["alpha.md"]
    );

    let tags_none = NoteFilter {
        tags_none: vec!["rust".into(), "extra".into()],
        ..NoteFilter::default()
    };
    assert_eq!(
        ids(&list_notes(&index, &tags_none).unwrap()),
        vec!["aardvark.md", "dir/gamma.md", "dir/sub/unicode.md"]
    );

    let prefix = NoteFilter {
        path_prefix: Some("/dir".into()),
        ..NoteFilter::default()
    };
    assert_eq!(
        ids(&list_notes(&index, &prefix).unwrap()),
        vec!["dir/gamma.md", "dir/sub/unicode.md"]
    );

    let with_tasks = NoteFilter {
        has_tasks: Some(true),
        ..NoteFilter::default()
    };
    assert_eq!(
        ids(&list_notes(&index, &with_tasks).unwrap()),
        vec!["alpha.md"]
    );
    let without_tasks = NoteFilter {
        has_tasks: Some(false),
        ..NoteFilter::default()
    };
    assert!(!ids(&list_notes(&index, &without_tasks).unwrap()).contains(&"alpha.md".into()));

    let unchecked = NoteFilter {
        has_unchecked_tasks: Some(true),
        ..NoteFilter::default()
    };
    assert_eq!(
        ids(&list_notes(&index, &unchecked).unwrap()),
        vec!["alpha.md"]
    );
    let no_unchecked = NoteFilter {
        has_unchecked_tasks: Some(false),
        ..NoteFilter::default()
    };
    assert!(!ids(&list_notes(&index, &no_unchecked).unwrap()).contains(&"alpha.md".into()));

    let created_after = NoteFilter {
        created_after: Some("2024-02-01".into()),
        ..NoteFilter::default()
    };
    assert_eq!(
        ids(&list_notes(&index, &created_after).unwrap()),
        vec!["beta.md"]
    );

    let created_before = NoteFilter {
        created_before: Some("2024-01-01".into()),
        ..NoteFilter::default()
    };
    assert_eq!(
        ids(&list_notes(&index, &created_before).unwrap()),
        vec![
            "aardvark.md",
            "alpha.md",
            "dir/gamma.md",
            "dir/sub/unicode.md"
        ]
    );

    let updated_after = NoteFilter {
        updated_after: Some("2024-04-01".into()),
        ..NoteFilter::default()
    };
    assert_eq!(
        ids(&list_notes(&index, &updated_after).unwrap()),
        vec!["beta.md"]
    );

    let updated_before = NoteFilter {
        updated_before: Some("2024-02-15".into()),
        ..NoteFilter::default()
    };
    assert_eq!(
        ids(&list_notes(&index, &updated_before).unwrap()),
        vec!["aardvark.md", "dir/gamma.md", "dir/sub/unicode.md"]
    );
}

#[test]
fn list_notes_filters_frontmatter_predicates() {
    let (_dir, _store, index) = setup(TokenizerKind::CjkBigram);

    let exists = NoteFilter {
        frontmatter: vec![FrontmatterPredicate::KeyExists("category".into())],
        ..NoteFilter::default()
    };
    assert_eq!(
        ids(&list_notes(&index, &exists).unwrap()),
        vec!["alpha.md", "beta.md"]
    );

    let exists_created = NoteFilter {
        frontmatter: vec![FrontmatterPredicate::KeyExists("created".into())],
        ..NoteFilter::default()
    };
    assert_eq!(
        ids(&list_notes(&index, &exists_created).unwrap()),
        vec![
            "aardvark.md",
            "alpha.md",
            "beta.md",
            "dir/gamma.md",
            "dir/sub/unicode.md"
        ]
    );

    let equals_extra = NoteFilter {
        frontmatter: vec![FrontmatterPredicate::Equals {
            key: "numbered".into(),
            value: json!(42),
        }],
        ..NoteFilter::default()
    };
    assert_eq!(
        ids(&list_notes(&index, &equals_extra).unwrap()),
        vec!["alpha.md"]
    );

    let equals_title = NoteFilter {
        frontmatter: vec![FrontmatterPredicate::Equals {
            key: "title".into(),
            value: json!("Beta Notes"),
        }],
        ..NoteFilter::default()
    };
    assert_eq!(
        ids(&list_notes(&index, &equals_title).unwrap()),
        vec!["beta.md"]
    );

    let contains_string = NoteFilter {
        frontmatter: vec![FrontmatterPredicate::Contains {
            key: "category".into(),
            needle: "DOC".into(),
        }],
        ..NoteFilter::default()
    };
    assert_eq!(
        ids(&list_notes(&index, &contains_string).unwrap()),
        vec!["alpha.md"]
    );

    let contains_array = NoteFilter {
        frontmatter: vec![FrontmatterPredicate::Contains {
            key: "labels".into(),
            needle: "rustlang".into(),
        }],
        ..NoteFilter::default()
    };
    assert_eq!(
        ids(&list_notes(&index, &contains_array).unwrap()),
        vec!["alpha.md"]
    );

    let contains_cjk = NoteFilter {
        frontmatter: vec![FrontmatterPredicate::Contains {
            key: "labels".into(),
            needle: "索引".into(),
        }],
        ..NoteFilter::default()
    };
    assert_eq!(
        ids(&list_notes(&index, &contains_cjk).unwrap()),
        vec!["alpha.md"]
    );

    let contains_scalar = NoteFilter {
        frontmatter: vec![FrontmatterPredicate::Contains {
            key: "numbered".into(),
            needle: "4".into(),
        }],
        ..NoteFilter::default()
    };
    assert_eq!(
        ids(&list_notes(&index, &contains_scalar).unwrap()),
        vec!["alpha.md"]
    );
}

#[test]
fn list_notes_sorts_and_paginates() {
    let (_dir, _store, index) = setup(TokenizerKind::CjkBigram);

    let title = NoteFilter {
        sort: NoteSort::TitleAsc,
        ..NoteFilter::default()
    };
    let title_ids = ids(&list_notes(&index, &title).unwrap());
    assert_eq!(title_ids[0], "alpha.md");
    assert_eq!(title_ids[1], "beta.md");
    assert_eq!(title_ids[2], "dir/gamma.md");
    assert_eq!(title_ids[3], "dir/sub/unicode.md");
    assert_eq!(title_ids[4], "aardvark.md");

    let updated = NoteFilter {
        sort: NoteSort::UpdatedDesc,
        ..NoteFilter::default()
    };
    assert_eq!(
        ids(&list_notes(&index, &updated).unwrap()),
        vec![
            "beta.md",
            "alpha.md",
            "aardvark.md",
            "dir/sub/unicode.md",
            "dir/gamma.md"
        ]
    );

    let created = NoteFilter {
        sort: NoteSort::CreatedDesc,
        ..NoteFilter::default()
    };
    assert_eq!(
        ids(&list_notes(&index, &created).unwrap()),
        vec![
            "beta.md",
            "alpha.md",
            "dir/gamma.md",
            "dir/sub/unicode.md",
            "aardvark.md"
        ]
    );

    let page = NoteFilter {
        limit: Some(2),
        offset: Some(1),
        ..NoteFilter::default()
    };
    assert_eq!(
        ids(&list_notes(&index, &page).unwrap()),
        vec!["alpha.md", "beta.md"]
    );

    let past_end = NoteFilter {
        offset: Some(99),
        ..NoteFilter::default()
    };
    assert!(list_notes(&index, &past_end).unwrap().is_empty());
}

#[test]
fn get_note_returns_summary_or_none() {
    let (_dir, _store, index) = setup(TokenizerKind::CjkBigram);
    let alpha = get_note(&index, &note_id("alpha.md")).unwrap().unwrap();
    assert_eq!(alpha.title, "Alpha Guide");
    assert_eq!(alpha.frontmatter_format, FrontmatterFormat::Yaml);
    assert_eq!(alpha.tags, vec!["extra", "fts", "rust"]);
    assert_eq!(alpha.aliases, vec!["a1", "first"]);
    assert_eq!(alpha.created.as_deref(), Some("2024-01-01"));
    assert_eq!(alpha.updated.as_deref(), Some("2024-03-01"));
    assert_eq!(alpha.extra.get("category"), Some(&json!("docs")));

    assert!(get_note(&index, &note_id("missing.md")).unwrap().is_none());
}

#[test]
fn get_note_reports_none_format_for_plain_markdown() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "plain.md", "# Plain\n\nJust text.\n");
    let store = VaultStore::new(dir.path(), &VaultConfig::default()).unwrap();
    let (index, _) = VaultIndex::build(&store, TokenizerKind::CjkBigram).unwrap();
    let summary = get_note(&index, &note_id("plain.md")).unwrap().unwrap();
    assert_eq!(summary.frontmatter_format, FrontmatterFormat::None);
    assert!(summary.tags.is_empty());
    assert!(summary.aliases.is_empty());
    assert!(summary.extra.is_empty());
}

#[test]
fn search_notes_uses_cjk_bigram_and_clean_snippet() {
    let (_dir, store, index) = setup(TokenizerKind::CjkBigram);
    let hits = search_notes(&index, Some(&store), "知识", &NoteFilter::default(), 10).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].note.id, note_id("alpha.md"));
    let snippet = hits[0].snippet.as_deref().unwrap();
    assert!(snippet.contains("知识图谱"), "snippet was: {snippet}");
    assert!(
        !snippet.contains("知识 识图"),
        "snippet had bigram artifacts"
    );
    assert!(!snippet.contains("---"));
}

#[test]
fn search_notes_combines_filter_and_limit() {
    let (_dir, store, index) = setup(TokenizerKind::CjkBigram);
    let hits = search_notes(
        &index,
        Some(&store),
        "sharedterm",
        &NoteFilter::default(),
        10,
    )
    .unwrap();
    let hit_ids = ids(&hits.iter().map(|hit| hit.note.clone()).collect::<Vec<_>>());
    assert!(hit_ids.contains(&"alpha.md".into()));
    assert!(hit_ids.contains(&"beta.md".into()));

    let filter = NoteFilter {
        tags_all: vec!["fts".into()],
        limit: Some(1),
        offset: Some(3),
        ..NoteFilter::default()
    };
    let filtered = search_notes(&index, Some(&store), "sharedterm", &filter, 10).unwrap();
    assert_eq!(filtered.len(), 1);
    assert_eq!(filtered[0].note.id, note_id("alpha.md"));

    let limited = search_notes(
        &index,
        Some(&store),
        "sharedterm",
        &NoteFilter::default(),
        1,
    )
    .unwrap();
    assert_eq!(limited.len(), 1);

    let no_store = search_notes(&index, None, "sharedterm", &NoteFilter::default(), 10).unwrap();
    assert!(!no_store.is_empty());
    assert!(no_store.iter().all(|hit| hit.snippet.is_none()));

    assert!(
        search_notes(&index, Some(&store), "   ", &NoteFilter::default(), 10)
            .unwrap()
            .is_empty()
    );
    assert!(
        search_notes(
            &index,
            Some(&store),
            "sharedterm",
            &NoteFilter::default(),
            0
        )
        .unwrap()
        .is_empty()
    );
}

#[test]
fn search_notes_works_for_trigram_and_unicode61() {
    let (_dir, trigram_store, trigram_index) = setup(TokenizerKind::Trigram);
    let hits = search_notes(
        &trigram_index,
        Some(&trigram_store),
        "索引架",
        &NoteFilter::default(),
        10,
    )
    .unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].note.id, note_id("dir/gamma.md"));
    assert!(hits[0].snippet.as_deref().unwrap().contains("索引架构"));

    let (_dir, unicode_store, unicode_index) = setup(TokenizerKind::Unicode61);
    let hits = search_notes(
        &unicode_index,
        Some(&unicode_store),
        "索引架构",
        &NoteFilter::default(),
        10,
    )
    .unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].note.id, note_id("dir/gamma.md"));

    let latin = search_notes(
        &unicode_index,
        Some(&unicode_store),
        "sharedterm",
        &NoteFilter::default(),
        10,
    )
    .unwrap();
    assert_eq!(latin.len(), 2);
}

#[test]
fn fuzzy_find_matches_title_path_alias_and_handles_edges() {
    let (_dir, _store, index) = setup(TokenizerKind::CjkBigram);

    let by_title = fuzzy_find(&index, "zeta", 10).unwrap();
    assert!(!by_title.is_empty());
    assert_eq!(by_title[0].note.id, note_id("aardvark.md"));
    assert!(by_title[0].score > 0);

    let by_path = fuzzy_find(&index, "unicode.md", 10).unwrap();
    assert!(!by_path.is_empty());
    assert_eq!(by_path[0].note.id, note_id("dir/sub/unicode.md"));

    let by_alias = fuzzy_find(&index, "b1", 10).unwrap();
    assert!(by_alias.iter().any(|m| m.note.id == note_id("beta.md")));

    let limited = fuzzy_find(&index, "a", 1).unwrap();
    assert_eq!(limited.len(), 1);

    assert!(fuzzy_find(&index, "   ", 10).unwrap().is_empty());
    assert!(fuzzy_find(&index, "alpha", 0).unwrap().is_empty());
}

#[test]
fn list_notes_filters_cover_and_icon_as_first_class_fields() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "covered.md",
        "---\ntitle: Covered\ncover: attachments/cover.png\nicon: 🚀\n---\n",
    );
    write_file(
        dir.path(),
        "plain.md",
        "---\ntitle: Plain\ncover: https://example.com/c.png\n---\n",
    );
    let store = VaultStore::new(dir.path(), &VaultConfig::default()).unwrap();
    let (index, _) = VaultIndex::build(&store, TokenizerKind::CjkBigram).unwrap();
    let summary = get_note(&index, &note_id("covered.md")).unwrap().unwrap();
    assert_eq!(summary.cover.as_deref(), Some("attachments/cover.png"));
    assert_eq!(summary.icon.as_deref(), Some("🚀"));
    assert!(!summary.extra.contains_key("cover"));

    let by_cover = NoteFilter {
        frontmatter: vec![FrontmatterPredicate::Equals {
            key: "cover".into(),
            value: json!("attachments/cover.png"),
        }],
        ..NoteFilter::default()
    };
    assert_eq!(
        ids(&list_notes(&index, &by_cover).unwrap()),
        vec!["covered.md"]
    );

    let by_icon = NoteFilter {
        frontmatter: vec![FrontmatterPredicate::Contains {
            key: "icon".into(),
            needle: "🚀".into(),
        }],
        ..NoteFilter::default()
    };
    assert_eq!(
        ids(&list_notes(&index, &by_icon).unwrap()),
        vec!["covered.md"]
    );

    let cover_exists = NoteFilter {
        frontmatter: vec![FrontmatterPredicate::KeyExists("cover".into())],
        ..NoteFilter::default()
    };
    assert_eq!(
        ids(&list_notes(&index, &cover_exists).unwrap()),
        vec!["covered.md", "plain.md"]
    );
}
