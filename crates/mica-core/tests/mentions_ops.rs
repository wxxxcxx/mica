//! Public-API tests for unlinked mention detection and conversion.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;
use std::path::Path;

use mica_core::{
    MicaError, NoteId, VaultConfig, VaultIndex, VaultStore, backlinks, find_unlinked_mentions,
    link_mention,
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
        "target.md",
        concat!(
            "---\n",
            "title: Rust Lang\n",
            "aliases: [锈蚀, Ferris, target]\n",
            "---\n\n",
            "# Rust Lang\n\n",
            "Target body mentions Rust Lang itself.\n",
        ),
    );
    write_file(
        root,
        "source.md",
        concat!(
            "---\n",
            "title: Source Note\n",
            "aliases: [Rust Lang]\n",
            "---\n\n",
            "# Rust Lang\n\n",
            "Mention Rust Lang and 前锈蚀后 here.\n",
            "Also ferris appears, and Rust Language does not match.\n",
            "See target and retarget and targetfish.\n",
            "`Rust Lang` inline code stays.\n",
            "```sh\n",
            "Rust Lang in fence\n",
            "```\n",
            "Already [[Rust Lang]] and [Rust Lang](target.md).\n",
            "An image ![Rust Lang](pic.png) stays.\n",
            "Inline <em>Rust Lang inline</em> stays.\n",
            "Tag #target stays.\n",
            "<div>\n",
            "Rust Lang in html\n",
            "</div>\n",
        ),
    );
    let config = VaultConfig::default();
    let store = VaultStore::new(root, &config).unwrap();
    let (index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    (dir, store, index)
}

fn note(id: &str) -> NoteId {
    NoteId::new(id).unwrap()
}

#[test]
fn find_unlinked_mentions_matches_title_and_aliases_and_excludes_noise() {
    let (_dir, store, index) = setup();
    let mentions = find_unlinked_mentions(&index, &store, &note("target.md")).unwrap();
    let texts: Vec<&str> = mentions
        .iter()
        .map(|mention| mention.matched_text.as_str())
        .collect();
    assert_eq!(texts, ["Rust Lang", "锈蚀", "ferris", "target"]);
    for mention in &mentions {
        assert_eq!(mention.source_id.as_str(), "source.md");
        assert_eq!(mention.source_title, "Source Note");
        assert_eq!(mention.target_id.as_str(), "target.md");
        assert!(!mention.snippet.contains('\n'), "{}", mention.snippet);
        assert!(
            mention.span.end - mention.span.start == mention.matched_text.len(),
            "span mismatch for {}",
            mention.matched_text
        );
    }
    let first = &mentions[0];
    let bytes = fs::read_to_string(_dir.path().join("source.md")).unwrap();
    assert_eq!(
        &bytes[first.span.start..first.span.end],
        first.matched_text.as_str()
    );
    assert!(
        first.snippet.contains("Mention Rust Lang"),
        "{}",
        first.snippet
    );
    let missing = find_unlinked_mentions(&index, &store, &note("missing.md")).unwrap_err();
    assert!(matches!(missing, MicaError::NoteNotFound(id) if id.as_str() == "missing.md"));
}

#[test]
fn link_mention_rewrites_span_and_updates_index_and_backlinks() {
    let (_dir, store, mut index) = setup();
    let target = note("target.md");
    let source = note("source.md");
    let mentions = find_unlinked_mentions(&index, &store, &target).unwrap();
    let before = backlinks(&index, &target).unwrap().len();

    let first = &mentions[0];
    let report = link_mention(&store, &mut index, &target, &source, first.span).unwrap();
    assert_eq!(report.replacement, "[[target|Rust Lang]]");
    assert_eq!(report.span, first.span);
    let updated = fs::read_to_string(_dir.path().join("source.md")).unwrap();
    assert!(
        updated.contains("Mention [[target|Rust Lang]] and 前锈蚀后 here."),
        "{updated}"
    );
    let after = backlinks(&index, &target).unwrap().len();
    assert_eq!(after, before + 1);
    let remaining = find_unlinked_mentions(&index, &store, &target).unwrap();
    assert_eq!(remaining.len(), mentions.len() - 1);
    assert!(!remaining.iter().any(|mention| mention.span == first.span));

    let stale = link_mention(&store, &mut index, &target, &source, first.span).unwrap_err();
    assert!(
        matches!(&stale, MicaError::InvalidOperation(message) if message == "mention span no longer matches target note"
            || message == "mention span is not inside linkable body text"),
        "unexpected error: {stale}"
    );

    let plain_target = remaining
        .iter()
        .find(|mention| mention.matched_text == "target")
        .unwrap();
    let plain_report =
        link_mention(&store, &mut index, &target, &source, plain_target.span).unwrap();
    assert_eq!(plain_report.replacement, "[[target]]");
    let updated = fs::read_to_string(_dir.path().join("source.md")).unwrap();
    assert!(
        updated.contains("See [[target]] and retarget and targetfish."),
        "{updated}"
    );

    let self_link = link_mention(&store, &mut index, &target, &target, first.span).unwrap_err();
    assert!(matches!(self_link, MicaError::InvalidOperation(_)));
}

#[test]
fn link_mention_upgrades_duplicate_stems_to_full_path() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(
        root,
        "a/dup.md",
        "---\ntitle: Same\naliases: [a/dup]\n---\n\n# Same\n",
    );
    write_file(root, "b/dup.md", "---\ntitle: Other\n---\n\n# Other\n");
    write_file(
        root,
        "source.md",
        "# Source\n\nMention Same and a/dup here.\n",
    );
    let config = VaultConfig::default();
    let store = VaultStore::new(root, &config).unwrap();
    let (mut index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    let target = note("a/dup.md");
    let source = note("source.md");
    let mentions = find_unlinked_mentions(&index, &store, &target).unwrap();
    assert_eq!(mentions.len(), 2);
    let bare = mentions
        .iter()
        .find(|mention| mention.matched_text == "a/dup")
        .unwrap();
    let report = link_mention(&store, &mut index, &target, &source, bare.span).unwrap();
    assert_eq!(report.replacement, "[[a/dup]]");
    let updated = fs::read_to_string(root.join("source.md")).unwrap();
    assert!(
        updated.contains("Mention Same and [[a/dup]] here."),
        "{updated}"
    );
    assert_eq!(backlinks(&index, &target).unwrap().len(), 1);
    let mentions = find_unlinked_mentions(&index, &store, &target).unwrap();
    assert_eq!(mentions.len(), 1);
    let report = link_mention(&store, &mut index, &target, &source, mentions[0].span).unwrap();
    assert_eq!(report.replacement, "[[a/dup|Same]]");
    let updated = fs::read_to_string(root.join("source.md")).unwrap();
    assert!(
        updated.contains("Mention [[a/dup|Same]] and [[a/dup]] here."),
        "{updated}"
    );
    assert_eq!(backlinks(&index, &target).unwrap().len(), 2);

    let wrong_span = link_mention(
        &store,
        &mut index,
        &target,
        &source,
        mica_core::Span { start: 0, end: 2 },
    )
    .unwrap_err();
    assert!(matches!(wrong_span, MicaError::InvalidOperation(_)));
}
