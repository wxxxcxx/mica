//! Public-API tests for NoteId normalization.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use mica_core::{MicaError, NoteId};

#[test]
fn normalizes_separators_and_leading_dot_slash() {
    let id = NoteId::new(".\\notes\\\\rust.md").unwrap();
    assert_eq!(id.as_str(), "notes/rust.md");
    assert_eq!(id.stem(), "rust");
    assert_eq!(id.parent_dir(), "notes");
    assert_eq!(id.normalized_key(), "notes/rust.md");
}

#[test]
fn strips_leading_slashes_and_parent_dir_for_root_note() {
    let id = NoteId::new("/readme.md").unwrap();
    assert_eq!(id.as_str(), "readme.md");
    assert_eq!(id.stem(), "readme");
    assert_eq!(id.parent_dir(), "");
}

#[test]
fn rejects_empty_and_parent_escaping_ids() {
    assert!(matches!(NoteId::new(""), Err(MicaError::InvalidNoteId(_))));
    assert!(matches!(
        NoteId::new("./"),
        Err(MicaError::InvalidNoteId(_))
    ));
    assert!(matches!(
        NoteId::new("../secret.md"),
        Err(MicaError::InvalidNoteId(_))
    ));
    assert!(matches!(
        NoteId::new("notes/../../x.md"),
        Err(MicaError::InvalidNoteId(_))
    ));
}

#[test]
fn stem_without_md_suffix_and_case_insensitive_key() {
    let id = NoteId::new("Notes/Rust.MD").unwrap();
    assert_eq!(id.stem(), "Rust");
    assert_eq!(id.parent_dir(), "Notes");
    assert_eq!(id.normalized_key(), "notes/rust.md");
}
