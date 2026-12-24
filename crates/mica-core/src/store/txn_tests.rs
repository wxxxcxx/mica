//! Unit tests for multi-file transaction rollback.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;
use std::path::Path;

use tempfile::TempDir;

use super::*;
use crate::config::VaultConfig;

fn entry_names(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

#[test]
fn commit_failure_rolls_back_already_committed_writes_and_cleans_temps() {
    let dir = TempDir::new().unwrap();
    let store = VaultStore::new(dir.path(), &VaultConfig::default()).unwrap();
    fs::write(dir.path().join("a.md"), "original a").unwrap();
    fs::create_dir(dir.path().join("b.md")).unwrap();
    let writes = vec![
        NoteWrite {
            id: NoteId::new("a.md").unwrap(),
            content: "new a".to_owned(),
            create_only: false,
        },
        NoteWrite {
            id: NoteId::new("b.md").unwrap(),
            content: "new b".to_owned(),
            create_only: false,
        },
    ];
    let err = store.commit_transaction(None, writes).unwrap_err();
    assert!(matches!(err, MicaError::Io { .. }), "{err}");
    assert_eq!(
        fs::read_to_string(dir.path().join("a.md")).unwrap(),
        "original a"
    );
    assert!(dir.path().join("b.md").is_dir());
    let mut names: Vec<String> = entry_names(dir.path())
        .into_iter()
        .filter(|name| name != ".mica")
        .collect();
    names.sort();
    assert_eq!(names, vec!["a.md", "b.md"]);
}
