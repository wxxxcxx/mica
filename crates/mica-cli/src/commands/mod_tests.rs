//! Unit tests for command error categories and exit-code mapping.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use mica_core::{MicaError, NoteId};
use std::path::PathBuf;

use super::{ErrorKind, fail_core};

#[test]
fn error_kind_maps_to_exit_code() {
    assert_eq!(ErrorKind::Generic.exit_code(), 1);
    assert_eq!(ErrorKind::Usage.exit_code(), 2);
    assert_eq!(ErrorKind::NotFound.exit_code(), 3);
    assert_eq!(ErrorKind::Conflict.exit_code(), 4);
    assert_eq!(ErrorKind::Auth.exit_code(), 5);
    assert_eq!(ErrorKind::Unavailable.exit_code(), 6);
}

#[test]
fn fail_core_classifies_mica_error_variants() {
    let cases = [
        (
            MicaError::NoteNotFound(NoteId::new("a.md".to_owned()).unwrap()),
            ErrorKind::NotFound,
        ),
        (
            MicaError::TemplateNotFound("daily".to_owned()),
            ErrorKind::NotFound,
        ),
        (
            MicaError::NoteAlreadyExists(NoteId::new("a.md".to_owned()).unwrap()),
            ErrorKind::Conflict,
        ),
        (
            MicaError::ContentHashMismatch {
                current: "abc".to_owned(),
            },
            ErrorKind::Conflict,
        ),
        (MicaError::InvalidNoteId("bad".to_owned()), ErrorKind::Usage),
        (
            MicaError::InvalidOperation("nope".to_owned()),
            ErrorKind::Usage,
        ),
        (
            MicaError::Config {
                path: PathBuf::from(".mica.toml"),
                message: "bad".to_owned(),
            },
            ErrorKind::Generic,
        ),
        (MicaError::Index("broken".to_owned()), ErrorKind::Generic),
    ];
    for (err, expected) in cases {
        let command = fail_core::<()>(Err(err)).unwrap_err();
        assert_eq!(
            command.exit_code(),
            expected.exit_code(),
            "{}",
            command.message()
        );
    }
}
