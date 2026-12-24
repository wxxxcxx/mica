//! Unit tests for the cross-process vault write lock.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::sync::mpsc;
use std::thread;
use std::time::Duration;

use tempfile::TempDir;

use super::*;
use crate::config::VaultConfig;
use crate::model::NoteId;
use crate::store::VaultStore;

#[test]
fn write_lock_times_out_when_another_writer_holds_it() {
    let dir = TempDir::new().unwrap();
    let root = dir.path().to_path_buf();
    let (tx, rx) = mpsc::channel();
    let holder_root = root.clone();
    let holder = thread::spawn(move || {
        let _guard = lock_vault_root(&holder_root).unwrap();
        tx.send(()).unwrap();
        thread::sleep(Duration::from_millis(250));
    });
    rx.recv().unwrap();
    let err = lock_vault_root_with_timeout(&root, Duration::from_millis(80)).unwrap_err();
    assert!(
        err.to_string()
            .contains("timed out waiting for vault write lock"),
        "{err}"
    );
    holder.join().unwrap();
}

#[test]
fn concurrent_writers_serialize_without_corrupting_files() {
    let dir = TempDir::new().unwrap();
    let config = VaultConfig::default();
    let store = VaultStore::new(dir.path(), &config).unwrap();
    let (tx, rx) = mpsc::channel();
    let first_store = store.clone();
    let first = thread::spawn(move || {
        let _guard = first_store.lock_writes().unwrap();
        tx.send(()).unwrap();
        thread::sleep(Duration::from_millis(120));
        first_store
            .write_note_atomic(&NoteId::new("a.md").unwrap(), "a")
            .unwrap();
    });
    rx.recv().unwrap();
    let second_store = store.clone();
    let started = std::time::Instant::now();
    let second = thread::spawn(move || {
        second_store
            .write_note_atomic(&NoteId::new("b.md").unwrap(), "b")
            .unwrap();
    });
    second.join().unwrap();
    first.join().unwrap();
    assert!(started.elapsed() >= Duration::from_millis(80));
    assert_eq!(
        std::fs::read_to_string(dir.path().join("a.md")).unwrap(),
        "a"
    );
    assert_eq!(
        std::fs::read_to_string(dir.path().join("b.md")).unwrap(),
        "b"
    );
}
