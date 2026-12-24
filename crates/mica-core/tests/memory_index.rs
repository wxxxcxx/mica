//! Integration tests for the pure in-memory index engine (M5-T1).
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;
use std::path::{Path, PathBuf};

use mica_core::index::{IndexedNote, MemoryIndex};
use mica_core::{
    DiagnosticKind, LinkKind, LinkResolution, NoteId, TokenizerKind, VaultConfig, VaultStore,
};
use tempfile::TempDir;

fn write_file(root: &Path, rel: &str, content: &str) -> PathBuf {
    let path = root.join(rel);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(&path, content).unwrap();
    path
}

fn open_store(root: &Path) -> VaultStore {
    VaultStore::new(root, &VaultConfig::default()).unwrap()
}

fn note_id(raw: &str) -> NoteId {
    NoteId::new(raw).unwrap()
}

fn build_index(store: &VaultStore, kind: TokenizerKind) -> MemoryIndex {
    MemoryIndex::build(store, kind).unwrap().0
}

fn search_ids(index: &MemoryIndex, query: &str, limit: usize) -> Vec<NoteId> {
    index
        .search_bm25(query, limit)
        .unwrap()
        .into_iter()
        .map(|(id, _score)| id)
        .collect()
}

fn expect_note<'a>(index: &'a MemoryIndex, raw: &str) -> &'a IndexedNote {
    index
        .get_note(&note_id(raw))
        .unwrap_or_else(|| panic!("missing note {raw}"))
}

#[test]
fn parallel_build_populates_metadata_graph_and_never_writes_sqlite() {
    let dir = TempDir::new().unwrap();
    let alpha = "\
---
title: Alpha Note
tags: [rust, fts]
aliases: [a1, first]
created: 2024-01-01
updated: 2024-02-01
extra_key: 42
---
# Alpha Heading

Body with inline #topic tag and [[beta]] plus [b](beta.md) and [[missing-note]].

- [x] finished task
- [ ] open task

![logo](assets/logo.png)
![[diagram.svg]]
";
    write_file(dir.path(), "alpha.md", alpha);
    write_file(dir.path(), "beta.md", "# Beta\n\nSimple note.\n");
    write_file(dir.path(), "broken.md", "---\ntitle: unclosed\n");
    for n in 0..24 {
        let rel = format!("bulk/note-{n:02}.md");
        let content = format!("# Bulk {n}\n\nBody number {n} with [[beta]].\n");
        write_file(dir.path(), &rel, &content);
    }

    let store = open_store(dir.path());
    let (index, report) = MemoryIndex::build(&store, TokenizerKind::CjkBigram).unwrap();
    assert_eq!(report.added, 27);
    assert_eq!(report.removed, 0);
    assert!(report.rebuilt);
    assert!(report.links_recomputed);
    assert_eq!(index.tokenizer(), TokenizerKind::CjkBigram);
    assert_eq!(index.notes().len(), 27);

    let alpha_note = expect_note(&index, "alpha.md");
    assert_eq!(alpha_note.summary.title, "Alpha Note");
    assert_eq!(
        alpha_note.summary.frontmatter_format,
        mica_core::FrontmatterFormat::Yaml
    );
    assert_eq!(
        alpha_note.summary.tags,
        vec!["fts", "rust", "topic"]
            .into_iter()
            .map(str::to_owned)
            .collect::<Vec<_>>()
    );
    assert_eq!(alpha_note.summary.aliases, vec!["a1", "first"]);
    assert_eq!(alpha_note.summary.created.as_deref(), Some("2024-01-01"));
    assert_eq!(alpha_note.summary.updated.as_deref(), Some("2024-02-01"));
    assert_eq!(
        alpha_note.summary.extra.get("extra_key"),
        Some(&serde_json::json!(42))
    );
    assert_eq!(alpha_note.headings.len(), 1);
    assert_eq!(alpha_note.headings[0].text, "Alpha Heading");
    assert_eq!(alpha_note.tasks.len(), 2);
    assert!(alpha_note.tasks[0].checked);
    assert!(!alpha_note.tasks[1].checked);
    assert_eq!(alpha_note.assets.len(), 2);
    assert_eq!(alpha_note.raw_links.len(), 3);
    assert_eq!(alpha_note.content_hash, VaultStore::hash_content(alpha));
    assert_eq!(alpha_note.size, alpha.len() as u64);
    assert!(alpha_note.mtime_ns > 0);

    let broken_note = expect_note(&index, "broken.md");
    assert_eq!(broken_note.diagnostics.len(), 1);
    assert_eq!(
        broken_note.diagnostics[0].kind,
        DiagnosticKind::UnclosedFrontmatter
    );

    let tags = index.tags();
    assert!(tags.get("rust").unwrap().contains(&note_id("alpha.md")));
    assert!(tags.get("topic").unwrap().contains(&note_id("alpha.md")));
    assert!(tags.get("fts").unwrap().contains(&note_id("alpha.md")));

    let alpha_links = index.outgoing_links(&note_id("alpha.md"));
    assert_eq!(alpha_links.len(), 3);
    assert_eq!(alpha_links[0].kind, LinkKind::Wiki);
    assert_eq!(
        alpha_links[0].resolution,
        LinkResolution::Resolved {
            target: note_id("beta.md"),
            heading: None,
        }
    );
    assert_eq!(
        alpha_links[1].resolution,
        LinkResolution::Resolved {
            target: note_id("beta.md"),
            heading: None,
        }
    );
    assert_eq!(alpha_links[2].resolution, LinkResolution::Broken);

    let beta_backlinks = index.backlinks(&note_id("beta.md"));
    assert!(
        beta_backlinks
            .iter()
            .any(|link| link.source_id == note_id("alpha.md"))
    );
    assert_eq!(beta_backlinks.len(), 26);

    assert!(!dir.path().join(".mica/index.db").exists());
    assert!(!dir.path().join(".mica").exists());
}

#[test]
fn bm25_ranks_title_above_body_and_ignores_filename() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "title.md", "# quantum\n\nfiller words here\n");
    write_file(dir.path(), "body.md", "# other\n\nquantum filler\n");
    write_file(
        dir.path(),
        "filename_only.md",
        "# unrelated\n\nnothing to see\n",
    );
    write_file(dir.path(), "plain_stem.md", "bodyword only\n");
    let store = open_store(dir.path());
    let index = build_index(&store, TokenizerKind::CjkBigram);

    let ranked = index.search_bm25("quantum", 10).unwrap();
    assert_eq!(ranked.len(), 2);
    assert_eq!(ranked[0].0, note_id("title.md"));
    assert_eq!(ranked[1].0, note_id("body.md"));
    assert!(ranked[0].1 > ranked[1].1);

    assert!(search_ids(&index, "filename_only", 10).is_empty());
    assert!(search_ids(&index, "plain_stem", 10).is_empty());
    assert_eq!(
        search_ids(&index, "bodyword", 10),
        vec![note_id("plain_stem.md")]
    );
    assert!(search_ids(&index, "title", 10).is_empty());
    assert!(search_ids(&index, "   ", 10).is_empty());
    assert!(index.search_bm25("quantum", 0).unwrap().is_empty());
}

#[test]
fn cjk_bigram_tokenizer_matches_chinese_and_latin_words() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "zh.md", "# 索引架构设计\n\n全文搜索引擎\n");
    write_file(
        dir.path(),
        "latin.md",
        "# Rust Memory Index\n\nEngine internals.\n",
    );
    write_file(dir.path(), "single.md", "# 火\n\nSingle char.\n");
    let store = open_store(dir.path());
    let index = build_index(&store, TokenizerKind::CjkBigram);

    for query in ["索引", "架构", "搜索", "RUST", "memory"] {
        let hits = search_ids(&index, query, 10);
        assert!(!hits.is_empty(), "query `{query}` returned no hits");
    }
    assert_eq!(search_ids(&index, "架构", 10)[0], note_id("zh.md"));
    assert_eq!(search_ids(&index, "RUST", 10)[0], note_id("latin.md"));
    assert_eq!(search_ids(&index, "火", 10), vec![note_id("single.md")]);
}

#[test]
fn trigram_tokenizer_matches_chinese_and_preserves_short_tokens() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "zh.md", "# 索引架构\n\n全文搜索引擎\n");
    write_file(dir.path(), "short.md", "# ab\n\nTiny token.\n");
    let store = open_store(dir.path());
    let index = build_index(&store, TokenizerKind::Trigram);

    assert_eq!(search_ids(&index, "索引架", 10), vec![note_id("zh.md")]);
    assert_eq!(search_ids(&index, "索引架构", 10), vec![note_id("zh.md")]);
    assert_eq!(search_ids(&index, "AB", 10), vec![note_id("short.md")]);
}

#[test]
fn unicode61_tokenizer_splits_words_and_lowercases() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "en.md", "# Hello World\n\nrust memory engine\n");
    write_file(dir.path(), "zh.md", "# 索引架构\n\nsearchable\n");
    let store = open_store(dir.path());
    let index = build_index(&store, TokenizerKind::Unicode61);

    assert_eq!(search_ids(&index, "hello", 10), vec![note_id("en.md")]);
    assert_eq!(search_ids(&index, "RUST", 10), vec![note_id("en.md")]);
    assert_eq!(
        search_ids(&index, "memory engine", 10),
        vec![note_id("en.md")]
    );
    assert_eq!(search_ids(&index, "索引架构", 10), vec![note_id("zh.md")]);
    assert!(!search_ids(&index, "索引", 10).contains(&note_id("zh.md")));
}

#[test]
fn upsert_note_removes_stale_terms_and_updates_tags() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "b.md",
        "---\ntags: [oldtag]\n---\n# Old Title\n\noldterm body\n",
    );
    write_file(dir.path(), "a.md", "# A\n\nLinks to [[b]].\n");
    let store = open_store(dir.path());
    let mut index = build_index(&store, TokenizerKind::CjkBigram);

    assert_eq!(search_ids(&index, "oldterm", 10), vec![note_id("b.md")]);
    assert!(index.tags().contains_key("oldtag"));

    write_file(
        dir.path(),
        "b.md",
        "---\ntags: [newtag]\n---\n# Old Title\n\nnewterm body\n",
    );
    assert!(index.upsert_note(&store, &note_id("b.md")).unwrap());

    assert!(search_ids(&index, "oldterm", 10).is_empty());
    assert_eq!(search_ids(&index, "newterm", 10), vec![note_id("b.md")]);
    assert!(!index.tags().contains_key("oldtag"));
    assert!(
        index
            .tags()
            .get("newtag")
            .unwrap()
            .contains(&note_id("b.md"))
    );
    assert_eq!(
        index.outgoing_links(&note_id("a.md"))[0].resolution,
        LinkResolution::Resolved {
            target: note_id("b.md"),
            heading: None,
        }
    );
    assert_eq!(index.backlinks(&note_id("b.md")).len(), 1);
    assert_eq!(
        expect_note(&index, "b.md").content_hash,
        VaultStore::hash_content("---\ntags: [newtag]\n---\n# Old Title\n\nnewterm body\n")
    );

    assert!(!index.upsert_note(&store, &note_id("b.md")).unwrap());
}

#[test]
fn upsert_note_identity_change_recomputes_title_links() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "b.md", "# Old Title\n\nBody.\n");
    write_file(dir.path(), "c.md", "# C\n\nSee [[Old Title]].\n");
    let store = open_store(dir.path());
    let mut index = build_index(&store, TokenizerKind::CjkBigram);
    assert_eq!(
        index.outgoing_links(&note_id("c.md"))[0].resolution,
        LinkResolution::Resolved {
            target: note_id("b.md"),
            heading: None,
        }
    );

    write_file(dir.path(), "b.md", "# New Title\n\nBody.\n");
    assert!(index.upsert_note(&store, &note_id("b.md")).unwrap());

    assert_eq!(
        index.outgoing_links(&note_id("c.md"))[0].resolution,
        LinkResolution::Broken
    );
    assert!(index.backlinks(&note_id("b.md")).is_empty());
}

#[test]
fn remove_note_marks_incoming_links_broken_and_removes_search_document() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "a.md", "# A\n\nPoints to [[b]].\n");
    write_file(
        dir.path(),
        "b.md",
        "---\ntags: [gone]\n---\n# Beta\n\nuniqueterm\n",
    );
    let store = open_store(dir.path());
    let mut index = build_index(&store, TokenizerKind::CjkBigram);

    assert_eq!(search_ids(&index, "uniqueterm", 10), vec![note_id("b.md")]);
    assert_eq!(index.backlinks(&note_id("b.md")).len(), 1);

    assert!(index.remove_note(&note_id("b.md")).unwrap());
    assert!(!index.remove_note(&note_id("b.md")).unwrap());

    assert!(index.get_note(&note_id("b.md")).is_none());
    assert!(search_ids(&index, "uniqueterm", 10).is_empty());
    assert!(index.tags().get("gone").is_none());
    let links = index.outgoing_links(&note_id("a.md"));
    assert_eq!(links.len(), 1);
    assert_eq!(links[0].resolution, LinkResolution::Broken);
    assert!(index.backlinks(&note_id("b.md")).is_empty());
}

#[test]
fn link_resolution_reports_resolved_broken_and_ambiguous() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "one/dup.md", "# One Dup\n");
    write_file(dir.path(), "two/dup.md", "# Two Dup\n");
    write_file(
        dir.path(),
        "alias.md",
        "---\naliases: [nickname]\n---\n# Alias Target\n",
    );
    write_file(
        dir.path(),
        "links.md",
        "# Links\n\n[[one/dup]]\n[[dup]]\n[[missing]]\n[[nickname]]\n[[Alias Target]]\n",
    );
    let store = open_store(dir.path());
    let index = build_index(&store, TokenizerKind::CjkBigram);

    let links = index.outgoing_links(&note_id("links.md"));
    assert_eq!(links.len(), 5);
    assert_eq!(
        links[0].resolution,
        LinkResolution::Resolved {
            target: note_id("one/dup.md"),
            heading: None,
        }
    );
    assert_eq!(
        links[1].resolution,
        LinkResolution::Ambiguous {
            candidates: vec![note_id("one/dup.md"), note_id("two/dup.md")],
        }
    );
    assert_eq!(links[2].resolution, LinkResolution::Broken);
    assert_eq!(
        links[3].resolution,
        LinkResolution::Resolved {
            target: note_id("alias.md"),
            heading: None,
        }
    );
    assert_eq!(
        links[4].resolution,
        LinkResolution::Resolved {
            target: note_id("alias.md"),
            heading: None,
        }
    );

    assert_eq!(index.backlinks(&note_id("one/dup.md")).len(), 1);
    assert!(index.backlinks(&note_id("two/dup.md")).is_empty());
    let alias_backlinks = index.backlinks(&note_id("alias.md"));
    assert_eq!(alias_backlinks.len(), 2);
    assert!(
        alias_backlinks
            .iter()
            .all(|link| link.source_id == note_id("links.md") && link.source_title == "Links")
    );
}

#[test]
fn sync_and_rebuild_keep_index_consistent_with_disk() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "a.md", "# A\n\nfirstterm\n");
    let store = open_store(dir.path());
    let mut index = build_index(&store, TokenizerKind::CjkBigram);

    let report = index.sync(&store).unwrap();
    assert_eq!(report.unchanged, 1);
    assert_eq!(report.added, 0);
    assert_eq!(report.updated, 0);

    write_file(dir.path(), "a.md", "# A\n\nsecondterm longer body\n");
    write_file(dir.path(), "b.md", "# B\n\nLink to [[a]].\n");
    let report = index.sync(&store).unwrap();
    assert_eq!(report.added, 1);
    assert_eq!(report.updated, 1);
    assert_eq!(report.removed, 0);
    assert!(report.links_recomputed);
    assert!(search_ids(&index, "firstterm", 10).is_empty());
    assert_eq!(search_ids(&index, "secondterm", 10), vec![note_id("a.md")]);
    assert_eq!(index.backlinks(&note_id("a.md")).len(), 1);

    fs::remove_file(dir.path().join("b.md")).unwrap();
    let report = index.sync(&store).unwrap();
    assert_eq!(report.removed, 1);
    assert!(index.get_note(&note_id("b.md")).is_none());
    assert!(index.backlinks(&note_id("a.md")).is_empty());

    write_file(dir.path(), "c.md", "# C\n\nthirdterm\n");
    let report = index.rebuild(&store).unwrap();
    assert!(report.rebuilt);
    assert_eq!(report.added, 2);
    assert_eq!(index.notes().len(), 2);
    assert_eq!(search_ids(&index, "thirdterm", 10), vec![note_id("c.md")]);
    assert_eq!(index.tokenizer(), TokenizerKind::CjkBigram);
}
