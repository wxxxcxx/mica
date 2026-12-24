//! Unit tests for write outcomes and index-failure warnings.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;

use tempfile::TempDir;

use super::*;
use crate::config::VaultConfig;
use crate::index::VaultIndex;
use crate::model::NoteId;
use crate::store::VaultStore;

fn open() -> (TempDir, VaultStore, VaultIndex, NoteId) {
    let dir = TempDir::new().unwrap();
    fs::write(dir.path().join("note.md"), "# Note\n").unwrap();
    let config = VaultConfig::default();
    let store = VaultStore::new(dir.path(), &config).unwrap();
    let (index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    (dir, store, index, NoteId::new("note.md").unwrap())
}

#[test]
fn patch_index_failure_returns_success_with_warning_and_retry_is_idempotent() {
    let (dir, store, mut index, id) = open();
    let config = VaultConfig::default();
    let patch = FrontmatterPatch {
        title: Some("Updated".to_owned()),
        add_tags: vec!["zzz".to_owned()],
        ..FrontmatterPatch::default()
    };
    index.fail_next_upsert = Some("simulated index failure".to_owned());
    let outcome = patch_frontmatter_outcome(&store, &mut index, &config, &id, &patch).unwrap();
    let warning = outcome.index_warning.unwrap();
    assert!(warning.contains("simulated index failure"), "{warning}");
    assert_eq!(outcome.value.summary.title, "Updated");
    assert!(outcome.value.summary.tags.contains(&"zzz".to_owned()));
    let disk = fs::read_to_string(dir.path().join("note.md")).unwrap();
    assert!(disk.contains("title: Updated"), "{disk}");
    assert_eq!(disk.matches("zzz").count(), 1, "{disk}");

    index.sync(&store).unwrap();
    let retried = patch_frontmatter_outcome(&store, &mut index, &config, &id, &patch).unwrap();
    assert!(retried.index_warning.is_none());
    let after = fs::read_to_string(dir.path().join("note.md")).unwrap();
    assert_eq!(after.matches("zzz").count(), 1, "{after}");
}

#[test]
fn create_index_failure_returns_warning_with_disk_summary() {
    let dir = TempDir::new().unwrap();
    let config = VaultConfig::default();
    let store = VaultStore::new(dir.path(), &config).unwrap();
    let (mut index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    index.fail_next_upsert = Some("simulated create index failure".to_owned());
    let options = CreateNoteOptions {
        title: "Fresh".to_owned(),
        path: Some(NoteId::new("fresh.md").unwrap()),
        tags: vec!["alpha".to_owned()],
        ..CreateNoteOptions::default()
    };
    let outcome = create_note_with_cursor_outcome(&store, &mut index, &config, &options).unwrap();
    assert!(
        outcome
            .index_warning
            .as_deref()
            .is_some_and(|w| w.contains("simulated create index failure"))
    );
    assert_eq!(outcome.value.0.title, "Fresh");
    assert_eq!(outcome.value.0.tags, vec!["alpha".to_owned()]);
    let disk = fs::read_to_string(dir.path().join("fresh.md")).unwrap();
    assert!(disk.contains("title: Fresh"), "{disk}");
    index.sync(&store).unwrap();
    assert!(
        crate::get_note(&index, &NoteId::new("fresh.md").unwrap())
            .unwrap()
            .is_some()
    );
}
