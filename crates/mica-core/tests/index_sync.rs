//! Integration tests for the derived SQLite + FTS5 vault index.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use mica_core::{TokenizerKind, VaultConfig, VaultIndex, VaultStore};
use rusqlite::Connection;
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

fn open_index(root: &Path, tokenizer: TokenizerKind) -> VaultIndex {
    VaultIndex::open(root, tokenizer).unwrap()
}

fn db_conn(index: &VaultIndex) -> Connection {
    Connection::open(index.db_path()).unwrap()
}

fn scalar_i64(conn: &Connection, sql: &str) -> i64 {
    conn.query_row(sql, [], |row| row.get(0)).unwrap()
}

fn scalar_string(conn: &Connection, sql: &str) -> String {
    conn.query_row(sql, [], |row| row.get(0)).unwrap()
}

fn link_status(conn: &Connection, source: &str) -> (String, Option<String>) {
    conn.query_row(
        "SELECT status, target_id FROM links WHERE source_id = ?1 AND ord = 0",
        [source],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .unwrap()
}

#[test]
fn cold_sync_populates_all_tables() {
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
    let mut index = open_index(dir.path(), TokenizerKind::CjkBigram);
    let report = index.sync(&store).unwrap();
    assert_eq!(report.added, 3);
    assert_eq!(report.updated, 0);
    assert_eq!(report.unchanged, 0);
    assert_eq!(report.removed, 0);
    assert!(report.rebuilt);
    assert!(report.links_recomputed);

    let conn = db_conn(&index);
    assert_eq!(scalar_i64(&conn, "SELECT count(*) FROM notes"), 3);
    assert_eq!(
        scalar_string(&conn, "SELECT value FROM meta WHERE key = 'schema_version'"),
        "1"
    );
    assert_eq!(
        scalar_string(&conn, "SELECT value FROM meta WHERE key = 'tokenizer'"),
        "cjk_bigram"
    );
    let (title, format, created, updated, hash): (String, String, String, String, String) = conn
        .query_row(
            "SELECT title, frontmatter_format, created, updated, content_hash \
             FROM notes WHERE id = 'alpha.md'",
            [],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
        .unwrap();
    assert_eq!(title, "Alpha Note");
    assert_eq!(format, "yaml");
    assert_eq!(created, "2024-01-01");
    assert_eq!(updated, "2024-02-01");
    assert_eq!(hash, VaultStore::hash_content(alpha));
    let extra: String = conn
        .query_row(
            "SELECT extra_json FROM notes WHERE id = 'alpha.md'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(extra.contains("\"extra_key\":42"));
    let aliases: String = conn
        .query_row(
            "SELECT aliases_json FROM notes WHERE id = 'alpha.md'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(aliases, "[\"a1\",\"first\"]");

    let frontmatter_tags: i64 = conn
        .query_row(
            "SELECT count(*) FROM tags WHERE note_id = 'alpha.md' \
             AND source = 'frontmatter' AND span_start = -1 AND span_end = -1",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(frontmatter_tags, 2);
    let inline_tags: i64 = conn
        .query_row(
            "SELECT count(*) FROM tags WHERE note_id = 'alpha.md' \
             AND source = 'inline' AND tag = 'topic' AND span_start >= 0",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(inline_tags, 1);

    let headings: i64 = conn
        .query_row(
            "SELECT count(*) FROM headings WHERE note_id = 'alpha.md'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(headings, 1);

    let tasks: i64 = conn
        .query_row(
            "SELECT count(*) FROM tasks WHERE note_id = 'alpha.md'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(tasks, 2);
    let checked: i64 = conn
        .query_row(
            "SELECT checked FROM tasks WHERE note_id = 'alpha.md' AND ord = 0",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(checked, 1);

    let assets: i64 = conn
        .query_row(
            "SELECT count(*) FROM assets WHERE note_id = 'alpha.md'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(assets, 2);
    let kinds: Vec<String> = conn
        .prepare("SELECT kind FROM assets WHERE note_id = 'alpha.md' ORDER BY ord")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    assert_eq!(kinds, vec!["markdown_image", "wiki_embed"]);

    let diagnostics: i64 = conn
        .query_row(
            "SELECT count(*) FROM diagnostics WHERE note_id = 'broken.md'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(diagnostics, 1);
    let diag_kind = scalar_string(
        &conn,
        "SELECT kind FROM diagnostics WHERE note_id = 'broken.md'",
    );
    assert_eq!(diag_kind, "unclosed_frontmatter");

    let link_rows: i64 = conn
        .query_row(
            "SELECT count(*) FROM links WHERE source_id = 'alpha.md'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(link_rows, 3);
    let resolved: i64 = conn
        .query_row(
            "SELECT count(*) FROM links WHERE source_id = 'alpha.md' \
             AND status = 'resolved' AND target_id = 'beta.md'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(resolved, 2);
    let broken: i64 = conn
        .query_row(
            "SELECT count(*) FROM links WHERE source_id = 'alpha.md' \
             AND status = 'broken' AND target_id IS NULL",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(broken, 1);

    let fts_rows: i64 = scalar_i64(&conn, "SELECT count(*) FROM notes_fts");
    assert_eq!(fts_rows, 3);
}

#[test]
fn second_sync_reports_all_unchanged_without_link_recompute() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "a.md", "# A\n\nlinks to [[b]]\n");
    write_file(dir.path(), "b.md", "# B\n");
    let store = open_store(dir.path());
    let mut index = open_index(dir.path(), TokenizerKind::CjkBigram);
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
    let mut index = open_index(dir.path(), TokenizerKind::CjkBigram);
    index.sync(&store).unwrap();
    let conn = db_conn(&index);
    let before: i64 = conn
        .query_row("SELECT mtime_ns FROM notes WHERE id = 'note.md'", [], |r| {
            r.get(0)
        })
        .unwrap();
    let body_before: String = conn
        .query_row(
            "SELECT body FROM notes_fts WHERE note_id = 'note.md'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    drop(conn);

    let file = fs::File::options().write(true).open(&path).unwrap();
    file.set_modified(SystemTime::now() + Duration::from_secs(30))
        .unwrap();
    drop(file);

    let report = index.sync(&store).unwrap();
    assert_eq!(report.updated, 0);
    assert_eq!(report.unchanged, 1);
    assert_eq!(report.added, 0);
    assert!(!report.links_recomputed);

    let conn = db_conn(&index);
    let after: i64 = conn
        .query_row("SELECT mtime_ns FROM notes WHERE id = 'note.md'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_ne!(before, after);
    let body_after: String = conn
        .query_row(
            "SELECT body FROM notes_fts WHERE note_id = 'note.md'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(body_before, body_after);
}

#[test]
fn content_update_and_delete_clean_child_tables_and_fts() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "a.md",
        "# A\n\nlinks to [[b]] and #tag-one\n\n- [ ] task\n",
    );
    let b_path = write_file(dir.path(), "b.md", "# B\n\noriginal token\n");
    let store = open_store(dir.path());
    let mut index = open_index(dir.path(), TokenizerKind::CjkBigram);
    index.sync(&store).unwrap();

    write_file(dir.path(), "b.md", "# B\n\nreplacement keyword\n");
    let updated = index.sync(&store).unwrap();
    assert_eq!(updated.updated, 1);
    assert_eq!(updated.unchanged, 1);
    assert_eq!(updated.added, 0);
    assert!(updated.links_recomputed);
    assert!(!updated.rebuilt);

    let fts_hits = index.search_fts("keyword", 10).unwrap();
    assert_eq!(fts_hits.len(), 1);
    assert_eq!(fts_hits[0].as_str(), "b.md");
    assert!(index.search_fts("original", 10).unwrap().is_empty());

    fs::remove_file(&b_path).unwrap();
    let removed = index.sync(&store).unwrap();
    assert_eq!(removed.removed, 1);
    assert_eq!(removed.updated, 0);
    assert!(removed.links_recomputed);

    let conn = db_conn(&index);
    assert_eq!(
        scalar_i64(&conn, "SELECT count(*) FROM notes WHERE id = 'b.md'"),
        0
    );
    assert_eq!(
        scalar_i64(
            &conn,
            "SELECT count(*) FROM notes_fts WHERE note_id = 'b.md'"
        ),
        0
    );
    assert_eq!(
        scalar_i64(&conn, "SELECT count(*) FROM tags WHERE note_id = 'b.md'"),
        0
    );
    assert_eq!(
        scalar_i64(
            &conn,
            "SELECT count(*) FROM headings WHERE note_id = 'b.md'"
        ),
        0
    );
    let status: String = conn
        .query_row(
            "SELECT status FROM links WHERE source_id = 'a.md' AND ord = 0",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(status, "broken");
    let target_id: Option<String> = conn
        .query_row(
            "SELECT target_id FROM links WHERE source_id = 'a.md' AND ord = 0",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(target_id, None);

    drop(conn);
    write_file(dir.path(), "c.md", "# C\n\nfresh content\n");
    let added = index.sync(&store).unwrap();
    assert_eq!(added.added, 1);
    let conn = db_conn(&index);
    let tags: i64 = conn
        .query_row(
            "SELECT count(*) FROM tags WHERE note_id = 'a.md'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(tags, 1);
    let tasks: i64 = conn
        .query_row(
            "SELECT count(*) FROM tasks WHERE note_id = 'a.md'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(tasks, 1);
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
    let mut index = open_index(dir.path(), TokenizerKind::CjkBigram);
    index.sync(&store).unwrap();

    let conn = db_conn(&index);
    assert_eq!(link_status(&conn, "source.md").0, "broken");
    drop(conn);

    write_file(
        dir.path(),
        "target.md",
        "---\ntitle: Target Alias\n---\nbody changed\n",
    );
    let report = index.sync(&store).unwrap();
    assert_eq!(report.updated, 1);
    assert!(report.links_recomputed);

    let conn = db_conn(&index);
    let (status, target_id) = link_status(&conn, "source.md");
    assert_eq!(status, "resolved");
    assert_eq!(target_id.as_deref(), Some("target.md"));
    drop(conn);

    write_file(
        dir.path(),
        "target.md",
        "---\ntitle: Unrelated Title\naliases: [Target Alias]\n---\nbody changed twice\n",
    );
    let alias_report = index.sync(&store).unwrap();
    assert_eq!(alias_report.updated, 1);
    assert!(alias_report.links_recomputed);
    let conn = db_conn(&index);
    let (status, target_id) = link_status(&conn, "source.md");
    assert_eq!(status, "resolved");
    assert_eq!(target_id.as_deref(), Some("target.md"));
}

#[test]
fn tokenizer_switch_triggers_automatic_rebuild() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "zh.md", "索引架构设计\n");
    let store = open_store(dir.path());
    let mut index = open_index(dir.path(), TokenizerKind::CjkBigram);
    let first = index.sync(&store).unwrap();
    assert!(first.rebuilt);
    assert_eq!(first.added, 1);
    drop(index);

    let mut trigram = open_index(dir.path(), TokenizerKind::Trigram);
    let report = trigram.sync(&store).unwrap();
    assert!(report.rebuilt);
    assert_eq!(report.added, 1);
    assert_eq!(report.unchanged, 0);
    let hits = trigram.search_fts("索引架", 10).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].as_str(), "zh.md");
    let conn = db_conn(&trigram);
    assert_eq!(
        scalar_string(&conn, "SELECT value FROM meta WHERE key = 'tokenizer'"),
        "trigram"
    );
    drop(conn);
    drop(trigram);

    let mut unicode = open_index(dir.path(), TokenizerKind::Unicode61);
    let report = unicode.sync(&store).unwrap();
    assert!(report.rebuilt);
    assert_eq!(report.added, 1);
    drop(unicode);

    let mut back = open_index(dir.path(), TokenizerKind::CjkBigram);
    let report = back.sync(&store).unwrap();
    assert!(report.rebuilt);
    assert_eq!(report.added, 1);
    let conn = db_conn(&back);
    assert_eq!(
        scalar_string(&conn, "SELECT value FROM meta WHERE key = 'tokenizer'"),
        "cjk_bigram"
    );
    drop(conn);

    let forced = back.rebuild(&store).unwrap();
    assert!(forced.rebuilt);
    assert_eq!(forced.added, 1);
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
    let mut index = open_index(dir.path(), TokenizerKind::CjkBigram);
    index.sync(&store).unwrap();

    let ids = |query: &str, limit: usize| -> Vec<String> {
        index
            .search_fts(query, limit)
            .unwrap()
            .into_iter()
            .map(|id| id.as_str().to_owned())
            .collect()
    };
    assert_eq!(ids("索引", 10), vec!["zh.md"]);
    assert_eq!(ids("架构", 10), vec!["zh.md"]);
    assert_eq!(ids("索引 架构", 10), vec!["zh.md"]);
    assert_eq!(ids("rust", 10), vec!["zh.md"]);
    assert_eq!(ids("RUST ENGINE", 10), vec!["zh.md"]);
    assert_eq!(ids("搜索", 10), vec!["zh.md"]);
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
    let mut index = open_index(dir.path(), TokenizerKind::CjkBigram);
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
        let result = index.search_fts(query, 10);
        assert!(result.is_ok(), "query `{query}` failed: {result:?}");
    }
    let hits = index.search_fts("foo:bar", 10).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].as_str(), "a.md");
}

#[test]
fn ambiguous_links_store_candidates() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "source.md", "[[shared]]\n");
    write_file(dir.path(), "x/shared.md", "# X\n");
    write_file(dir.path(), "y/shared.md", "# Y\n");
    let store = open_store(dir.path());
    let mut index = open_index(dir.path(), TokenizerKind::CjkBigram);
    index.sync(&store).unwrap();

    let conn = db_conn(&index);
    let (status, candidates): (String, Option<String>) = conn
        .query_row(
            "SELECT status, candidates_json FROM links WHERE source_id = 'source.md'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(status, "ambiguous");
    assert_eq!(
        candidates.as_deref(),
        Some("[\"x/shared.md\",\"y/shared.md\"]")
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
    let mut index = open_index(dir.path(), TokenizerKind::CjkBigram);
    index.sync(&store).unwrap();
    let conn = db_conn(&index);
    assert_eq!(
        link_status(&conn, "source.md").1.as_deref(),
        Some("target.md")
    );
    assert_eq!(
        link_status(&conn, "other.md").1.as_deref(),
        Some("target.md")
    );
    drop(conn);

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

    let conn = db_conn(&index);
    let (status, target_id) = link_status(&conn, "source.md");
    assert_eq!(status, "resolved");
    assert_eq!(target_id.as_deref(), Some("other.md"));
    let (status, target_id) = link_status(&conn, "other.md");
    assert_eq!(status, "resolved");
    assert_eq!(target_id.as_deref(), Some("target.md"));
}
