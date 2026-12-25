//! Integration tests for directory-level watcher resyncs.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use mica_core::{LiveVault, NoteId, VaultWatcher};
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

fn wait_until(mut check: impl FnMut() -> bool, label: &str) {
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if check() {
            return;
        }
        assert!(Instant::now() < deadline, "timed out waiting for {label}");
        thread::sleep(Duration::from_millis(20));
    }
}

fn start_watcher(vault: &Arc<LiveVault>) -> (VaultWatcher, thread::JoinHandle<()>) {
    let store = vault.with_read(|store, _, _| Ok(store.clone())).unwrap();
    let (watcher, events) = VaultWatcher::start(store, Duration::from_millis(80)).unwrap();
    let watch_vault = Arc::clone(vault);
    let handle = thread::spawn(move || {
        while let Ok(event) = events.recv() {
            let _ = watch_vault.apply_watch_event(event);
        }
    });
    (watcher, handle)
}

fn stop_watcher(watcher: VaultWatcher, handle: thread::JoinHandle<()>) {
    drop(watcher);
    handle.join().unwrap();
}

#[test]
fn external_folder_rename_indexes_new_location_and_clears_old() {
    let outer = TempDir::new().unwrap();
    let root = outer.path().join("vault");
    fs::create_dir_all(&root).unwrap();
    write_file(
        &root,
        "a/note.md",
        "# Folder Note\n\nUnique pelican token.\n",
    );
    write_file(&root, "keep.md", "# Keep\n");
    let (vault, _) = LiveVault::open(&root).unwrap();
    let vault = Arc::new(vault);
    let (watcher, handle) = start_watcher(&vault);

    fs::rename(root.join("a"), root.join("b")).unwrap();
    wait_until(
        || {
            vault
                .with_read(|_store, index, _config| {
                    let moved = index.get_note(&note_id("b/note.md")).is_some();
                    let old_gone = index.get_note(&note_id("a/note.md")).is_none();
                    let hits = index.search_bm25("pelican", 5)?;
                    let searchable = hits.iter().any(|(id, _)| id.as_str() == "b/note.md");
                    Ok(moved && old_gone && searchable)
                })
                .unwrap()
        },
        "renamed folder note to be indexed and searchable",
    );

    vault
        .with_read(|_store, index, _config| {
            assert!(index.get_note(&note_id("a/note.md")).is_none());
            assert_eq!(index.notes().len(), 2);
            let hits = index.search_bm25("pelican", 5)?;
            assert_eq!(hits.len(), 1);
            assert_eq!(hits[0].0, note_id("b/note.md"));
            Ok(())
        })
        .unwrap();
    stop_watcher(watcher, handle);
}

#[test]
fn moved_in_folder_notes_are_indexed() {
    let outer = TempDir::new().unwrap();
    let root = outer.path().join("vault");
    let incoming = outer.path().join("incoming");
    fs::create_dir_all(&root).unwrap();
    fs::create_dir_all(&incoming).unwrap();
    write_file(&root, "seed.md", "# Seed\n");
    write_file(
        &incoming,
        "note.md",
        "# Incoming Note\n\nUnique axolotl token.\n",
    );
    let (vault, _) = LiveVault::open(&root).unwrap();
    let vault = Arc::new(vault);
    let (watcher, handle) = start_watcher(&vault);

    fs::rename(&incoming, root.join("moved")).unwrap();
    wait_until(
        || {
            vault
                .with_read(|_store, index, _config| {
                    let moved = index.get_note(&note_id("moved/note.md")).is_some();
                    let hits = index.search_bm25("axolotl", 5)?;
                    let searchable = hits.iter().any(|(id, _)| id.as_str() == "moved/note.md");
                    Ok(moved && searchable)
                })
                .unwrap()
        },
        "moved-in folder note to be indexed",
    );
    stop_watcher(watcher, handle);
}
