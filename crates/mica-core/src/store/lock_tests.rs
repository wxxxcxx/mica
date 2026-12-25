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

#[test]
fn nested_guards_keep_lock_until_outer_guard_drops() {
    let dir = TempDir::new().unwrap();
    let config = VaultConfig::default();
    let first = VaultStore::new(dir.path(), &config).unwrap();
    let second = VaultStore::new(dir.path(), &config).unwrap();
    let outer = first.lock_writes().unwrap();
    let inner = second.lock_writes().unwrap();
    drop(inner);
    let root = dir.path().to_path_buf();
    let probe_root = root.clone();
    let (tx, rx) = mpsc::channel();
    let probe = thread::spawn(move || {
        let result = lock_vault_root_with_timeout(&probe_root, Duration::from_millis(80));
        tx.send(result.map(|_| ())).unwrap();
    });
    let blocked = rx.recv().unwrap();
    assert!(
        blocked
            .unwrap_err()
            .to_string()
            .contains("timed out waiting for vault write lock")
    );
    probe.join().unwrap();
    drop(outer);
    lock_vault_root_with_timeout(&root, Duration::from_millis(200)).unwrap();
}

#[test]
fn write_lock_is_released_on_early_return() {
    let dir = TempDir::new().unwrap();
    let root = dir.path().to_path_buf();
    fn fail_after_lock(root: &std::path::Path) -> Result<(), MicaError> {
        let _guard = lock_vault_root(root)?;
        Err(MicaError::InvalidOperation("early return".to_owned()))
    }
    assert!(fail_after_lock(&root).is_err());
    lock_vault_root_with_timeout(&root, Duration::from_millis(100)).unwrap();
}

#[test]
fn core_writes_are_reentrant_and_wait_for_other_thread_writer() {
    use crate::edit::{CreateNoteOptions, create_note, rename_note};
    use crate::index::VaultIndex;

    let dir = TempDir::new().unwrap();
    let root = dir.path();
    std::fs::write(root.join("old.md"), "# Old\n").unwrap();
    std::fs::write(root.join("ref.md"), "[[old]]\n").unwrap();
    let config = VaultConfig::default();
    let store = VaultStore::new(root, &config).unwrap();
    let (mut index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    let guard = store.lock_writes().unwrap();

    let options = CreateNoteOptions {
        title: "Late Ref".to_owned(),
        path: Some(NoteId::new("late.md").unwrap()),
        body: Some("[[old]]".to_owned()),
        ..CreateNoteOptions::default()
    };
    create_note(&store, &mut index, &config, &options).unwrap();

    let rename_store = store.clone();
    let (mut rename_index, _) = VaultIndex::build(&rename_store, config.search.tokenizer).unwrap();
    let (done_tx, done_rx) = mpsc::channel();
    let handle = thread::spawn(move || {
        let result = rename_note(
            &rename_store,
            &mut rename_index,
            &NoteId::new("old.md").unwrap(),
            &NoteId::new("new.md").unwrap(),
        );
        done_tx.send(result.map(|_| ())).unwrap();
    });
    assert!(
        done_rx.recv_timeout(Duration::from_millis(80)).is_err(),
        "rename must wait for the held vault write lock"
    );
    drop(guard);
    let joined = done_rx.recv_timeout(Duration::from_secs(3)).unwrap();
    assert!(joined.is_ok(), "{joined:?}");
    handle.join().unwrap();
    assert!(!root.join("old.md").exists());
    assert!(root.join("new.md").is_file());
    assert_eq!(
        std::fs::read_to_string(root.join("ref.md")).unwrap(),
        "[[new]]\n"
    );
    assert!(
        std::fs::read_to_string(root.join("late.md"))
            .unwrap()
            .ends_with("[[new]]\n")
    );
}

#[test]
fn live_vault_with_write_allows_nested_core_write_api() {
    use crate::edit::{FrontmatterPatch, apply_note_edits, rename_note};
    use crate::index::LiveVault;

    let dir = TempDir::new().unwrap();
    let root = dir.path();
    std::fs::write(root.join("old.md"), "---\ntitle: Old\n---\n# Old\n").unwrap();
    std::fs::write(root.join("ref.md"), "[[old]]\n").unwrap();
    let (vault, _) = LiveVault::open(root).unwrap();
    let patch = FrontmatterPatch {
        title: Some("Patched".to_owned()),
        ..FrontmatterPatch::default()
    };
    vault
        .with_write(|store, index, config| {
            rename_note(
                store,
                index,
                &NoteId::new("old.md").unwrap(),
                &NoteId::new("new.md").unwrap(),
            )?;
            apply_note_edits(
                store,
                index,
                config,
                &NoteId::new("new.md").unwrap(),
                Some(&patch),
                None,
                None,
                None,
            )?;
            Ok(())
        })
        .unwrap();
    assert!(!root.join("old.md").exists());
    assert!(root.join("new.md").is_file());
    assert!(
        std::fs::read_to_string(root.join("new.md"))
            .unwrap()
            .contains("title: Patched")
    );
    assert_eq!(
        std::fs::read_to_string(root.join("ref.md")).unwrap(),
        "[[new]]\n"
    );
}

#[test]
fn apply_config_patch_plans_under_write_lock() {
    use crate::config::{ConfigOverrides, VaultConfigPatch, apply_config_patch};
    use crate::folders::set_folder_icon;

    let dir = TempDir::new().unwrap();
    let root = dir.path();
    std::fs::create_dir_all(root.join("notes")).unwrap();
    std::fs::write(root.join(".mica.toml"), "timezone = \"UTC\"\n").unwrap();
    let config = VaultConfig::load(root).unwrap();
    let store = VaultStore::new(root, &config).unwrap();
    let guard = store.lock_writes().unwrap();

    let (started_tx, started_rx) = mpsc::channel();
    let (done_tx, done_rx) = mpsc::channel();
    let root_buf = root.to_path_buf();
    let handle = thread::spawn(move || {
        started_tx.send(()).unwrap();
        let patch = VaultConfigPatch {
            locale: Some("en".to_owned()),
            ..VaultConfigPatch::default()
        };
        let result = apply_config_patch(&root_buf, &ConfigOverrides::default(), |_| None, &patch);
        done_tx.send(result.map(|_| ())).unwrap();
    });
    started_rx.recv().unwrap();
    thread::sleep(Duration::from_millis(100));
    set_folder_icon(&store, "notes", Some("⭐")).unwrap();
    drop(guard);
    done_rx
        .recv_timeout(Duration::from_secs(3))
        .unwrap()
        .unwrap();
    handle.join().unwrap();

    let loaded = VaultConfig::load(root).unwrap();
    assert_eq!(loaded.timezone, "UTC");
    assert_eq!(loaded.locale, "en");
    assert_eq!(loaded.folders.get("notes").map(String::as_str), Some("⭐"));
    let raw = std::fs::read_to_string(root.join(".mica/config.toml")).unwrap();
    assert!(raw.contains("locale = \"en\""), "{raw}");
    assert!(raw.contains("notes = \"⭐\""), "{raw}");
}

#[test]
fn folder_icon_legacy_migration_reads_config_under_write_lock() {
    use crate::config::CONFIG_FILE_NAME;
    use crate::folders::{list_folder_icons, set_folder_icon};

    let dir = TempDir::new().unwrap();
    let root = dir.path();
    for folder in ["legacy", "existing", "fresh"] {
        std::fs::create_dir_all(root.join(folder)).unwrap();
    }
    std::fs::create_dir_all(root.join(".mica")).unwrap();
    std::fs::write(
        root.join(CONFIG_FILE_NAME),
        "timezone = \"UTC\"\n\n[folders]\nexisting = \"🔥\"\n",
    )
    .unwrap();
    let legacy_path = root.join(".mica/folder-icons.toml");
    std::fs::write(&legacy_path, "[icons]\n\"legacy\" = \"📦\"\n").unwrap();
    let config = VaultConfig::load(root).unwrap();
    let store = VaultStore::new(root, &config).unwrap();
    let guard = store.lock_writes().unwrap();

    let (started_tx, started_rx) = mpsc::channel();
    let (done_tx, done_rx) = mpsc::channel();
    let list_store = store.clone();
    let handle = thread::spawn(move || {
        started_tx.send(()).unwrap();
        let result = list_folder_icons(&list_store);
        done_tx.send(result).unwrap();
    });
    started_rx.recv().unwrap();
    thread::sleep(Duration::from_millis(100));
    set_folder_icon(&store, "fresh", Some("⭐")).unwrap();
    drop(guard);
    let icons = done_rx
        .recv_timeout(Duration::from_secs(3))
        .unwrap()
        .unwrap();
    handle.join().unwrap();

    assert_eq!(icons.get("existing").map(String::as_str), Some("🔥"));
    assert_eq!(icons.get("legacy").map(String::as_str), Some("📦"));
    assert_eq!(icons.get("fresh").map(String::as_str), Some("⭐"));
    assert!(!legacy_path.exists());
    let loaded = VaultConfig::load(root).unwrap();
    assert_eq!(loaded.timezone, "UTC");
    assert_eq!(loaded.folders, icons);
}
