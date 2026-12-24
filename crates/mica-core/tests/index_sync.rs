//! Integration tests for the pure in-memory vault index.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use mica_core::{
    DiagnosticKind, FrontmatterFormat, LinkKind, LinkResolution, NoteId, TokenizerKind,
    VaultConfig, VaultIndex, VaultStore,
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

fn new_index(tokenizer: TokenizerKind) -> VaultIndex {
    VaultIndex::new(tokenizer).unwrap()
}

fn link_resolution(index: &VaultIndex, source: &str) -> LinkResolution {
    index.outgoing_links(&note_id(source))[0].resolution.clone()
}

fn search_ids(index: &VaultIndex, query: &str, limit: usize) -> Vec<String> {
    index
        .search_bm25(query, limit)
        .unwrap()
        .into_iter()
        .map(|(id, _score)| id.as_str().to_owned())
        .collect()
}

#[test]
fn cold_sync_populates_metadata_graph_and_search() {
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

Body text with inline #topic tag and [[beta]] plus [b](beta.md).

- [x] finished task
- [ ] open task

![logo](assets/logo.png)
![[diagram.svg]]
[[missing-note]]
";
    write_file(dir.path(), "alpha.md", alpha);
    write_file(dir.path(), "beta.md", "# Beta\n\nSimple note.\n");
    write_file(dir.path(), "broken.md", "---\ntitle: unclosed\n");

    let store = open_store(dir.path());
    let mut index = new_index(TokenizerKind::CjkBigram);
    let report = index.sync(&store).unwrap();
    assert_eq!(report.added, 3);
    assert_eq!(report.updated, 0);
    assert_eq!(report.unchanged, 0);
    assert_eq!(report.removed, 0);
    assert!(!report.rebuilt);
    assert!(report.links_recomputed);

    assert_eq!(index.notes().len(), 3);
    let alpha_note = index.get_note(&note_id("alpha.md")).unwrap();
    assert_eq!(alpha_note.summary.title, "Alpha Note");
    assert_eq!(
        alpha_note.summary.frontmatter_format,
        FrontmatterFormat::Yaml
    );
    assert_eq!(alpha_note.summary.created.as_deref(), Some("2024-01-01"));
    assert_eq!(alpha_note.summary.updated.as_deref(), Some("2024-02-01"));
    assert_eq!(alpha_note.content_hash, VaultStore::hash_content(alpha));
    assert_eq!(
        alpha_note.summary.extra.get("extra_key"),
        Some(&serde_json::json!(42))
    );
    assert_eq!(alpha_note.summary.aliases, vec!["a1", "first"]);
    assert_eq!(
        alpha_note.summary.tags,
        vec!["fts", "rust", "topic"]
            .into_iter()
            .map(str::to_owned)
            .collect::<Vec<_>>()
    );
    assert_eq!(alpha_note.headings.len(), 1);
    assert_eq!(alpha_note.tasks.len(), 2);
    assert!(alpha_note.tasks[0].checked);
    assert_eq!(alpha_note.assets.len(), 2);
    assert_eq!(
        alpha_note.assets[0].kind,
        mica_core::AssetKind::MarkdownImage
    );
    assert_eq!(alpha_note.assets[1].kind, mica_core::AssetKind::WikiEmbed);
    assert_eq!(alpha_note.raw_links.len(), 3);

    let broken_note = index.get_note(&note_id("broken.md")).unwrap();
    assert_eq!(broken_note.diagnostics.len(), 1);
    assert_eq!(
        broken_note.diagnostics[0].kind,
        DiagnosticKind::UnclosedFrontmatter
    );

    let links = index.outgoing_links(&note_id("alpha.md"));
    assert_eq!(links.len(), 3);
    assert_eq!(links[0].kind, LinkKind::Wiki);
    assert_eq!(
        links[0].resolution,
        LinkResolution::Resolved {
            target: note_id("beta.md"),
            heading: None,
        }
    );
    assert_eq!(
        links[1].resolution,
        LinkResolution::Resolved {
            target: note_id("beta.md"),
            heading: None,
        }
    );
    assert_eq!(links[2].resolution, LinkResolution::Broken);
    assert_eq!(index.backlinks(&note_id("beta.md")).len(), 2);

    assert_eq!(search_ids(&index, "Alpha", 10), vec!["alpha.md"]);
    assert!(!dir.path().join(".mica/index.db").exists());
    assert!(!dir.path().join(".mica").exists());
}

#[test]
fn build_reports_rebuilt_and_parses_parallel_batches() {
    let dir = TempDir::new().unwrap();
    for n in 0..16 {
        write_file(
            dir.path(),
            &format!("bulk/note-{n:02}.md"),
            &format!("# Bulk {n}\n\nbodyword {n}\n"),
        );
    }
    let store = open_store(dir.path());
    let (index, report) = VaultIndex::build(&store, TokenizerKind::CjkBigram).unwrap();
    assert_eq!(report.added, 16);
    assert!(report.rebuilt);
    assert!(report.links_recomputed);
    assert_eq!(index.notes().len(), 16);
    assert_eq!(search_ids(&index, "bodyword", 20).len(), 16);
    assert!(!dir.path().join(".mica").exists());
}

#[test]
fn second_sync_reports_all_unchanged_without_link_recompute() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "a.md", "# A\n\nlinks to [[b]]\n");
    write_file(dir.path(), "b.md", "# B\n");
    let store = open_store(dir.path());
    let mut index = new_index(TokenizerKind::CjkBigram);
    let first = index.sync(&store).unwrap();
    assert_eq!(first.added, 2);

    let second = index.sync(&store).unwrap();
    assert_eq!(second.added, 0);
    assert_eq!(second.updated, 0);
    assert_eq!(second.removed, 0);
    assert_eq!(second.unchanged, 2);
    assert!(!second.rebuilt);
    assert!(!second.links_recomputed);
}

#[test]
fn mtime_change_with_same_content_only_updates_metadata() {
    let dir = TempDir::new().unwrap();
    let path = write_file(dir.path(), "note.md", "# Note\n\nstable body\n");
    let store = open_store(dir.path());
    let mut index = new_index(TokenizerKind::CjkBigram);
    index.sync(&store).unwrap();
    let before = index.get_note(&note_id("note.md")).unwrap().clone();

    let file = fs::File::options().write(true).open(&path).unwrap();
    file.set_modified(SystemTime::now() + Duration::from_secs(30))
        .unwrap();
    drop(file);

    let report = index.sync(&store).unwrap();
    assert_eq!(report.updated, 0);
    assert_eq!(report.unchanged, 1);
    assert_eq!(report.added, 0);
    assert!(!report.links_recomputed);

    let after = index.get_note(&note_id("note.md")).unwrap();
    assert_ne!(before.mtime_ns, after.mtime_ns);
    assert_eq!(before.content_hash, after.content_hash);
    assert_eq!(search_ids(&index, "stable", 10), vec!["note.md"]);
}

#[test]
fn content_update_and_delete_clean_metadata_and_search() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "a.md",
        "# A\n\nlinks to [[b]] and #tag-one\n\n- [ ] task\n",
    );
    let b_path = write_file(
        dir.path(),
        "b.md",
        "---\ntags: [gone]\n---\n# B\n\noriginal token\n",
    );
    let store = open_store(dir.path());
    let mut index = new_index(TokenizerKind::CjkBigram);
    index.sync(&store).unwrap();
    assert!(index.tags().get("gone").unwrap().contains(&note_id("b.md")));

    write_file(dir.path(), "b.md", "# B\n\nreplacement keyword\n");
    let updated = index.sync(&store).unwrap();
    assert_eq!(updated.updated, 1);
    assert_eq!(updated.unchanged, 1);
    assert_eq!(updated.added, 0);
    assert!(updated.links_recomputed);
    assert!(!updated.rebuilt);

    assert_eq!(search_ids(&index, "keyword", 10), vec!["b.md"]);
    assert!(search_ids(&index, "original", 10).is_empty());
    assert!(!index.tags().contains_key("gone"));

    fs::remove_file(&b_path).unwrap();
    let removed = index.sync(&store).unwrap();
    assert_eq!(removed.removed, 1);
    assert_eq!(removed.updated, 0);
    assert!(removed.links_recomputed);

    assert!(index.get_note(&note_id("b.md")).is_none());
    assert!(index.tags().get("gone").is_none());
    assert_eq!(link_resolution(&index, "a.md"), LinkResolution::Broken);
    assert!(index.backlinks(&note_id("b.md")).is_empty());
    assert!(search_ids(&index, "keyword", 10).is_empty());

    write_file(dir.path(), "c.md", "# C\n\nfresh content\n");
    let added = index.sync(&store).unwrap();
    assert_eq!(added.added, 1);
    let a_note = index.get_note(&note_id("a.md")).unwrap();
    assert_eq!(a_note.summary.tags, vec!["tag-one"]);
    assert_eq!(a_note.tasks.len(), 1);
    assert!(!dir.path().join(".mica").exists());
}

#[test]
fn target_identity_change_recomputes_broken_links_to_resolved() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "source.md", "See [[Target Alias]].\n");
    write_file(
        dir.path(),
        "target.md",
        "---\ntitle: Unrelated Title\n---\nbody\n",
    );
    let store = open_store(dir.path());
    let mut index = new_index(TokenizerKind::CjkBigram);
    index.sync(&store).unwrap();
    assert_eq!(link_resolution(&index, "source.md"), LinkResolution::Broken);

    write_file(
        dir.path(),
        "target.md",
        "---\ntitle: Target Alias\n---\nbody changed\n",
    );
    let report = index.sync(&store).unwrap();
    assert_eq!(report.updated, 1);
    assert!(report.links_recomputed);
    assert_eq!(
        link_resolution(&index, "source.md"),
        LinkResolution::Resolved {
            target: note_id("target.md"),
            heading: None,
        }
    );

    write_file(
        dir.path(),
        "target.md",
        "---\ntitle: Unrelated Title\naliases: [Target Alias]\n---\nbody changed twice\n",
    );
    let alias_report = index.sync(&store).unwrap();
    assert_eq!(alias_report.updated, 1);
    assert!(alias_report.links_recomputed);
    assert_eq!(
        link_resolution(&index, "source.md"),
        LinkResolution::Resolved {
            target: note_id("target.md"),
            heading: None,
        }
    );
}

#[test]
fn tokenizer_configuration_drives_search_per_index() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "zh.md", "索引架构设计\n");
    let store = open_store(dir.path());

    let mut cjk = new_index(TokenizerKind::CjkBigram);
    let first = cjk.sync(&store).unwrap();
    assert_eq!(first.added, 1);
    assert_eq!(cjk.tokenizer(), TokenizerKind::CjkBigram);
    assert_eq!(search_ids(&cjk, "索引", 10), vec!["zh.md"]);

    let mut trigram = new_index(TokenizerKind::Trigram);
    let report = trigram.sync(&store).unwrap();
    assert_eq!(report.added, 1);
    assert_eq!(trigram.tokenizer(), TokenizerKind::Trigram);
    assert_eq!(search_ids(&trigram, "索引架", 10), vec!["zh.md"]);

    let mut unicode = new_index(TokenizerKind::Unicode61);
    let report = unicode.sync(&store).unwrap();
    assert_eq!(report.added, 1);
    assert_eq!(unicode.tokenizer(), TokenizerKind::Unicode61);
    assert_eq!(search_ids(&unicode, "索引架构设计", 10), vec!["zh.md"]);

    let forced = cjk.rebuild(&store).unwrap();
    assert!(forced.rebuilt);
    assert_eq!(forced.added, 1);
    assert_eq!(cjk.tokenizer(), TokenizerKind::CjkBigram);
    assert_eq!(search_ids(&cjk, "索引", 10), vec!["zh.md"]);
}

#[test]
fn cjk_bigram_search_hits_two_char_terms_and_english_words() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "zh.md",
        "---\ntitle: 索引架构\ntags: [搜索]\n---\n\
         这是关于倒排索引与架构设计的笔记，支持 Rust engine。\n",
    );
    write_file(
        dir.path(),
        "other.md",
        "---\ntitle: 烹饪笔记\n---\n今天学习做面条，没有技术内容。\n",
    );
    let store = open_store(dir.path());
    let mut index = new_index(TokenizerKind::CjkBigram);
    index.sync(&store).unwrap();

    let ids = |query: &str, limit: usize| search_ids(&index, query, limit);
    assert_eq!(ids("索引", 10), vec!["zh.md"]);
    assert_eq!(ids("架构", 10), vec!["zh.md"]);
    assert_eq!(ids("索引 架构", 10), vec!["zh.md"]);
    assert_eq!(ids("rust", 10), vec!["zh.md"]);
    assert_eq!(ids("RUST ENGINE", 10), vec!["zh.md"]);
    assert!(ids("不存在的词", 10).is_empty());
    assert!(ids("   ", 10).is_empty());
    assert_eq!(ids("索引 架构", 1).len(), 1);
    assert!(ids("索引 架构", 0).is_empty());
}

#[test]
fn special_symbol_queries_do_not_error() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "a.md", "alpha foo:bar baz content\n");
    let store = open_store(dir.path());
    let mut index = new_index(TokenizerKind::CjkBigram);
    index.sync(&store).unwrap();

    for query in [
        "foo:bar",
        "foo:bar - \"baz\"",
        "\"",
        "a OR b",
        "(*)",
        "NEAR(a b)",
        "a AND",
    ] {
        let result = index.search_bm25(query, 10);
        assert!(result.is_ok(), "query `{query}` failed: {result:?}");
    }
    let hits = index.search_bm25("foo bar", 10).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].0.as_str(), "a.md");
}

#[test]
fn ambiguous_links_report_candidates() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "source.md", "[[shared]]\n");
    write_file(dir.path(), "x/shared.md", "# X\n");
    write_file(dir.path(), "y/shared.md", "# Y\n");
    let store = open_store(dir.path());
    let mut index = new_index(TokenizerKind::CjkBigram);
    index.sync(&store).unwrap();

    assert_eq!(
        link_resolution(&index, "source.md"),
        LinkResolution::Ambiguous {
            candidates: vec![note_id("x/shared.md"), note_id("y/shared.md")],
        }
    );
}

#[test]
fn partial_recompute_resolves_updated_source_links_only() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "source.md",
        "---\ntitle: Source\n---\n[[target]]\n",
    );
    write_file(dir.path(), "target.md", "# Target\n");
    write_file(dir.path(), "other.md", "See [[target]]\n");
    let store = open_store(dir.path());
    let mut index = new_index(TokenizerKind::CjkBigram);
    index.sync(&store).unwrap();
    assert_eq!(
        link_resolution(&index, "source.md"),
        LinkResolution::Resolved {
            target: note_id("target.md"),
            heading: None,
        }
    );
    assert_eq!(
        link_resolution(&index, "other.md"),
        LinkResolution::Resolved {
            target: note_id("target.md"),
            heading: None,
        }
    );

    // Body-only edit keeps title/aliases stable, so only the updated note's
    // outgoing links are recomputed.
    write_file(
        dir.path(),
        "source.md",
        "---\ntitle: Source\n---\n[[other]]\n",
    );
    let report = index.sync(&store).unwrap();
    assert_eq!(report.updated, 1);
    assert_eq!(report.added, 0);
    assert_eq!(report.removed, 0);
    assert!(!report.rebuilt);
    assert!(report.links_recomputed);

    assert_eq!(
        link_resolution(&index, "source.md"),
        LinkResolution::Resolved {
            target: note_id("other.md"),
            heading: None,
        }
    );
    assert_eq!(
        link_resolution(&index, "other.md"),
        LinkResolution::Resolved {
            target: note_id("target.md"),
            heading: None,
        }
    );
}

#[test]
fn upsert_and_remove_note_maintain_search_graph() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "b.md", "# B\n\noldterm\n");
    write_file(dir.path(), "a.md", "# A\n\n[[b]]\n");
    let store = open_store(dir.path());
    let mut index = new_index(TokenizerKind::CjkBigram);
    index.sync(&store).unwrap();

    write_file(dir.path(), "b.md", "# B\n\nnewterm\n");
    assert!(index.upsert_note(&store, &note_id("b.md")).unwrap());
    assert!(search_ids(&index, "oldterm", 10).is_empty());
    assert_eq!(search_ids(&index, "newterm", 10), vec!["b.md"]);

    assert!(index.remove_note(&note_id("b.md")).unwrap());
    assert!(search_ids(&index, "newterm", 10).is_empty());
    assert_eq!(link_resolution(&index, "a.md"), LinkResolution::Broken);
    assert!(!dir.path().join(".mica").exists());
}
