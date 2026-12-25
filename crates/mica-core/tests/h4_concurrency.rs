//! Concurrency regression tests for H4 vault write serialization.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;
use std::path::Path;
use std::sync::{Arc, Barrier};
use std::thread;

use mica_core::{
    FrontmatterPatch, MicaError, NoteId, Span, VaultConfig, VaultIndex, VaultStore,
    append_note_body, apply_note_edits_with_body, link_mention, patch_frontmatter, rename_note,
};
use tempfile::TempDir;

fn write_file(root: &Path, rel: &str, content: &str) {
    let path = root.join(rel);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(path, content).unwrap();
}

fn note_id(raw: &str) -> NoteId {
    NoteId::new(raw).unwrap()
}

fn open_vault(root: &Path, config: &VaultConfig) -> (VaultStore, VaultIndex) {
    let store = VaultStore::new(root, config).unwrap();
    let (index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    (store, index)
}

#[test]
fn link_mention_syncs_before_planning_and_sees_new_duplicate_stem_note() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(
        root,
        "a/target.md",
        "---\ntitle: Target Title\n---\n# Target Title\n",
    );
    let config = VaultConfig::default();
    let (store, mut stale_index) = open_vault(root, &config);

    write_file(
        root,
        "source.md",
        "# Source\n\nMention Target Title here.\n",
    );
    write_file(root, "b/target.md", "# Other Target\n");
    let source_content = fs::read_to_string(root.join("source.md")).unwrap();
    let start = source_content.find("Target Title").unwrap();
    let span = Span {
        start,
        end: start + "Target Title".len(),
    };

    let report = link_mention(
        &store,
        &mut stale_index,
        &note_id("a/target.md"),
        &note_id("source.md"),
        span,
    )
    .unwrap();
    assert_eq!(report.replacement, "[[a/target|Target Title]]");
    let updated = fs::read_to_string(root.join("source.md")).unwrap();
    assert!(
        updated.contains("Mention [[a/target|Target Title]] here."),
        "{updated}"
    );
}

#[test]
fn apply_note_edits_rejects_stale_hash_without_overwriting() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "note.md", "---\ntitle: One\n---\n# One\n");
    let config = VaultConfig::default();
    let (store, mut index) = open_vault(root, &config);
    let id = note_id("note.md");
    let stale_hash = VaultStore::hash_content(&fs::read_to_string(root.join("note.md")).unwrap());
    write_file(root, "note.md", "---\ntitle: Two\n---\n# Two\n");

    let patch = FrontmatterPatch {
        title: Some("Three".to_owned()),
        ..FrontmatterPatch::default()
    };
    let err = apply_note_edits_with_body(
        &store,
        &mut index,
        &config,
        &id,
        Some(&patch),
        None,
        None,
        Some("appended"),
        Some(&stale_hash),
    )
    .unwrap_err();
    assert!(
        matches!(err, MicaError::ContentHashMismatch { .. }),
        "{err}"
    );
    let after = fs::read_to_string(root.join("note.md")).unwrap();
    assert!(after.contains("title: Two"), "{after}");
    assert!(!after.contains("appended"), "{after}");
}

#[test]
fn concurrent_rename_and_target_patch_never_lose_updates() {
    for _ in 0..4 {
        let dir = TempDir::new().unwrap();
        let root = dir.path();
        write_file(root, "old.md", "---\ntitle: Original\n---\n# Original\n");
        write_file(root, "ref.md", "[[old]]\n");
        let config = VaultConfig::default();
        let (store, mut index) = open_vault(root, &config);
        let (other_store, mut other_index) = open_vault(root, &config);
        let barrier = Arc::new(Barrier::new(2));

        let rename_barrier = barrier.clone();
        let rename_store = store.clone();
        let rename_handle = thread::spawn(move || {
            rename_barrier.wait();
            rename_note(
                &rename_store,
                &mut index,
                &note_id("old.md"),
                &note_id("new.md"),
            )
        });
        let other_barrier = barrier.clone();
        let patch = FrontmatterPatch {
            title: Some("Patched".to_owned()),
            ..FrontmatterPatch::default()
        };
        let patch_handle = thread::spawn(move || {
            other_barrier.wait();
            patch_frontmatter(
                &other_store,
                &mut other_index,
                &config,
                &note_id("old.md"),
                &patch,
            )
        });

        rename_handle.join().unwrap().unwrap();
        let patch_result = patch_handle.join().unwrap();
        assert!(!root.join("old.md").exists(), "old note was recreated");
        let new_content = fs::read_to_string(root.join("new.md")).unwrap();
        assert_eq!(
            fs::read_to_string(root.join("ref.md")).unwrap(),
            "[[new]]\n"
        );
        match patch_result {
            Ok(summary) => {
                assert_eq!(summary.title, "Patched");
                assert!(new_content.contains("title: Patched"), "{new_content}");
            }
            Err(err) => {
                assert!(
                    matches!(&err, MicaError::NoteNotFound(id) if id == &note_id("old.md")),
                    "unexpected patch error: {err}"
                );
                assert!(new_content.contains("title: Original"), "{new_content}");
            }
        }
    }
}

#[test]
fn concurrent_appends_preserve_every_update() {
    for _ in 0..4 {
        let dir = TempDir::new().unwrap();
        let root = dir.path();
        write_file(root, "note.md", "# Note\n");
        let config = VaultConfig::default();
        let (store, mut index) = open_vault(root, &config);
        let (store_b, mut index_b) = open_vault(root, &config);
        let barrier = Arc::new(Barrier::new(2));

        let barrier_a = barrier.clone();
        let store_a = store.clone();
        let handle_a = thread::spawn(move || {
            barrier_a.wait();
            append_note_body(&store_a, &mut index, &note_id("note.md"), "line-a").unwrap();
        });
        let barrier_b = barrier.clone();
        let handle_b = thread::spawn(move || {
            barrier_b.wait();
            append_note_body(&store_b, &mut index_b, &note_id("note.md"), "line-b").unwrap();
        });
        handle_a.join().unwrap();
        handle_b.join().unwrap();
        let content = fs::read_to_string(root.join("note.md")).unwrap();
        assert!(content.contains("line-a"), "{content}");
        assert!(content.contains("line-b"), "{content}");
    }
}
