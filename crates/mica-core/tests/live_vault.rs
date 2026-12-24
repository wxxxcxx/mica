//! Integration tests for the daemon-facing `LiveVault` coordinator.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use mica_core::{
    LinkResolution, LiveVault, NoteFilter, NoteId, VaultWatchEvent, audit_vault, list_notes,
    search_notes,
};
use tempfile::TempDir;

fn write_file(root: &Path, rel: &str, content: &str) -> PathBuf {
    let path = root.join(rel);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(&path, content).unwrap();
    path
}

fn note_id(raw: &str) -> NoteId {
    NoteId::new(raw).unwrap()
}

fn md_snapshot(root: &Path) -> BTreeMap<String, String> {
    let mut snapshot = BTreeMap::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for entry in fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                stack.push(path);
            } else if path.extension().is_some_and(|ext| ext == "md") {
                let rel = path
                    .strip_prefix(root)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/");
                snapshot.insert(rel, fs::read_to_string(&path).unwrap());
            }
        }
    }
    snapshot
}

#[test]
fn concurrent_reads_and_atomic_rebuilds_never_error_or_block() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "alpha.md", "# Alpha\n\nShared alpha token.\n");
    write_file(root, "beta.md", "# Beta\n\nLinks to [[alpha]].\n");
    for index in 0..300 {
        write_file(
            root,
            &format!("bulk/n{index:03}.md"),
            &format!("# Bulk {index}\n\nFiller body {index}.\n"),
        );
    }
    let expected = 302;
    let (vault, _) = LiveVault::open(root).unwrap();
    let vault = Arc::new(vault);

    let mut readers = Vec::new();
    for _ in 0..4 {
        let vault = Arc::clone(&vault);
        readers.push(thread::spawn(move || {
            let mut max_read = Duration::ZERO;
            for _ in 0..30 {
                let started = Instant::now();
                let count = vault
                    .with_read(|store, index, _config| {
                        let notes = list_notes(index, &NoteFilter::default())?;
                        let hits = search_notes(index, None, "alpha", &NoteFilter::default(), 5)?;
                        assert!(!hits.is_empty());
                        let report = audit_vault(index, store)?;
                        assert_eq!(report.summary.total_notes, expected);
                        Ok(notes.len())
                    })
                    .unwrap();
                max_read = max_read.max(started.elapsed());
                assert_eq!(count, expected);
            }
            max_read
        }));
    }
    let mut min_rebuild = Duration::MAX;
    for _ in 0..4 {
        let started = Instant::now();
        let report = vault.rebuild_atomic().unwrap();
        min_rebuild = min_rebuild.min(started.elapsed());
        assert!(report.rebuilt);
        assert_eq!(report.added, expected);
    }
    let max_read = readers
        .into_iter()
        .map(|reader| reader.join().unwrap())
        .max()
        .unwrap_or_default();
    assert!(
        max_read < Duration::from_millis(50),
        "reads stalled during rebuild: {max_read:?}"
    );
    assert!(
        max_read < min_rebuild,
        "read {max_read:?} not faster than rebuild {min_rebuild:?}"
    );
}

#[test]
fn incremental_events_update_links_broken_targets_and_orphans() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "alpha.md", "# Alpha\n\n[[beta]]\n");
    write_file(root, "beta.md", "# Beta\n");
    let (vault, _) = LiveVault::open(root).unwrap();
    let alpha = note_id("alpha.md");
    let beta = note_id("beta.md");

    vault
        .with_read(|_store, index, _config| {
            let links = index.outgoing_links(&alpha);
            assert_eq!(links.len(), 1);
            assert!(matches!(
                links[0].resolution,
                LinkResolution::Resolved { .. }
            ));
            assert_eq!(index.backlinks(&beta).len(), 1);
            Ok(())
        })
        .unwrap();

    fs::remove_file(root.join("beta.md")).unwrap();
    assert!(
        vault
            .apply_watch_event(VaultWatchEvent::NoteRemoved(beta.clone()))
            .unwrap()
    );
    vault
        .with_read(|store, index, _config| {
            assert!(index.get_note(&beta).is_none());
            let links = index.outgoing_links(&alpha);
            assert_eq!(links[0].resolution, LinkResolution::Broken);
            let report = audit_vault(index, store)?;
            assert_eq!(report.broken_links.len(), 1);
            assert!(report.orphan_notes.contains(&alpha));
            Ok(())
        })
        .unwrap();

    write_file(root, "beta.md", "# Beta Reborn\n");
    assert!(
        vault
            .apply_watch_event(VaultWatchEvent::NoteChanged(beta.clone()))
            .unwrap()
    );
    vault
        .with_read(|_store, index, _config| {
            assert_eq!(index.backlinks(&beta).len(), 1);
            assert!(matches!(
                index.outgoing_links(&alpha)[0].resolution,
                LinkResolution::Resolved { .. }
            ));
            Ok(())
        })
        .unwrap();

    write_file(root, "alpha.md", "# Alpha\n\n[[ghost]]\n");
    assert!(
        vault
            .apply_watch_event(VaultWatchEvent::NoteChanged(alpha.clone()))
            .unwrap()
    );
    vault
        .with_read(|_store, index, _config| {
            assert_eq!(
                index.outgoing_links(&alpha)[0].resolution,
                LinkResolution::Broken
            );
            Ok(())
        })
        .unwrap();

    // A `NoteChanged` for a vanished file falls back to removal.
    fs::remove_file(root.join("alpha.md")).unwrap();
    assert!(
        vault
            .apply_watch_event(VaultWatchEvent::NoteChanged(alpha.clone()))
            .unwrap()
    );
    // Replaying a removal for an absent note reports no change.
    assert!(
        !vault
            .apply_watch_event(VaultWatchEvent::NoteRemoved(alpha.clone()))
            .unwrap()
    );
    vault
        .with_read(|_store, index, _config| {
            assert!(index.get_note(&alpha).is_none());
            assert_eq!(index.notes().len(), 1);
            Ok(())
        })
        .unwrap();
}

#[test]
fn rescan_required_flags_needs_rebuild_until_manual_rebuild() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "seed.md", "# Seed\n");
    let (vault, _) = LiveVault::open(root).unwrap();
    assert_eq!(vault.index_status().unwrap().note_count, 1);

    write_file(root, "one.md", "# One\n\nUnique narwhal token.\n\n#fresh\n");
    write_file(root, "two.md", "# Two\n");
    fs::remove_file(root.join("seed.md")).unwrap();

    assert!(
        !vault
            .apply_watch_event(VaultWatchEvent::RescanRequired)
            .unwrap()
    );
    let status = vault.index_status().unwrap();
    assert!(status.needs_rebuild);
    assert!(!status.rebuilding);
    vault
        .with_read(|_store, index, _config| {
            let ids: Vec<String> = index
                .notes()
                .keys()
                .map(|id| id.as_str().to_owned())
                .collect();
            assert_eq!(ids, vec!["seed.md"]);
            Ok(())
        })
        .unwrap();

    vault.rebuild_atomic().unwrap();
    let status = vault.index_status().unwrap();
    assert!(!status.needs_rebuild);
    assert!(!status.rebuilding);
    assert_eq!(status.note_count, 2);
    vault
        .with_read(|_store, index, _config| {
            let ids: Vec<String> = index
                .notes()
                .keys()
                .map(|id| id.as_str().to_owned())
                .collect();
            assert_eq!(ids, vec!["one.md", "two.md"]);
            let hits = index.search_bm25("narwhal", 10)?;
            assert_eq!(hits.len(), 1);
            assert!(index.tags().contains_key("fresh"));
            Ok(())
        })
        .unwrap();
}

#[test]
fn open_initializes_index_status_with_valid_timestamp() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "alpha.md", "# Alpha\n");
    write_file(root, "beta.md", "# Beta\n");
    let (vault, report) = LiveVault::open(root).unwrap();

    let status = vault.index_status().unwrap();
    assert_eq!(status.note_count, 2);
    assert_eq!(status.last_rebuild_duration_ms, report.duration_ms);
    assert!(!status.rebuilding);
    assert!(!status.needs_rebuild);
    assert_iso_utc(&status.last_rebuilt_at);
}

fn assert_iso_utc(raw: &str) {
    assert_eq!(raw.len(), 20, "timestamp: {raw}");
    assert_eq!(&raw[4..5], "-", "timestamp: {raw}");
    assert_eq!(&raw[7..8], "-", "timestamp: {raw}");
    assert_eq!(&raw[10..11], "T", "timestamp: {raw}");
    assert_eq!(&raw[13..14], ":", "timestamp: {raw}");
    assert_eq!(&raw[16..17], ":", "timestamp: {raw}");
    assert_eq!(&raw[19..20], "Z", "timestamp: {raw}");
    for (start, end) in [(0, 4), (5, 7), (8, 10), (11, 13), (14, 16), (17, 19)] {
        assert!(
            raw[start..end].bytes().all(|byte| byte.is_ascii_digit()),
            "timestamp: {raw}"
        );
    }
    let month: u32 = raw[5..7].parse().unwrap();
    let day: u32 = raw[8..10].parse().unwrap();
    let hour: u32 = raw[11..13].parse().unwrap();
    let minute: u32 = raw[14..16].parse().unwrap();
    let second: u32 = raw[17..19].parse().unwrap();
    assert!((1..=12).contains(&month), "timestamp: {raw}");
    assert!((1..=31).contains(&day), "timestamp: {raw}");
    assert!(hour < 24, "timestamp: {raw}");
    assert!(minute < 60, "timestamp: {raw}");
    assert!(second < 60, "timestamp: {raw}");
}

#[test]
fn config_changed_reloads_config_and_rebuilds_atomically() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, ".mica.toml", "ignore = [\"drafts\"]\n");
    write_file(root, "drafts/a.md", "# Draft A\n");
    write_file(root, "keep.md", "# Keep\n");
    let (vault, _) = LiveVault::open(root).unwrap();
    assert_eq!(vault.config().unwrap().ignore, vec!["drafts".to_owned()]);
    assert_eq!(
        vault
            .with_read(|_, index, _| Ok(index.notes().len()))
            .unwrap(),
        1
    );

    write_file(root, ".mica.toml", "ignore = []\n");
    assert!(
        vault
            .apply_watch_event(VaultWatchEvent::ConfigChanged)
            .unwrap()
    );
    assert!(vault.config().unwrap().ignore.is_empty());
    vault
        .with_read(|_store, index, _config| {
            assert!(index.get_note(&note_id("drafts/a.md")).is_some());
            assert_eq!(index.notes().len(), 2);
            Ok(())
        })
        .unwrap();

    // Newly visible notes are now picked up incrementally with the reloaded store.
    write_file(root, "drafts/b.md", "# Draft B\n");
    assert!(
        vault
            .apply_watch_event(VaultWatchEvent::NoteChanged(note_id("drafts/b.md")))
            .unwrap()
    );
    vault
        .with_read(|_store, index, _config| {
            assert!(index.get_note(&note_id("drafts/b.md")).is_some());
            Ok(())
        })
        .unwrap();
}

#[test]
fn external_rename_updates_memory_and_never_rewrites_markdown_files() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "alpha.md", "# Alpha\n\nReference to [[old]].\n");
    write_file(
        root,
        "old.md",
        "# Old Title\n\nBody that must stay untouched.\n",
    );
    let (vault, _) = LiveVault::open(root).unwrap();
    let before = md_snapshot(root);

    fs::rename(root.join("old.md"), root.join("new.md")).unwrap();
    assert!(
        vault
            .apply_watch_event(VaultWatchEvent::NoteRemoved(note_id("old.md")))
            .unwrap()
    );
    assert!(
        vault
            .apply_watch_event(VaultWatchEvent::NoteChanged(note_id("new.md")))
            .unwrap()
    );

    vault
        .with_read(|_store, index, _config| {
            assert!(index.get_note(&note_id("old.md")).is_none());
            let renamed = index.get_note(&note_id("new.md")).unwrap();
            assert_eq!(renamed.summary.title, "Old Title");
            let links = index.outgoing_links(&note_id("alpha.md"));
            assert_eq!(links[0].resolution, LinkResolution::Broken);
            Ok(())
        })
        .unwrap();

    let after = md_snapshot(root);
    assert_eq!(after.get("alpha.md"), before.get("alpha.md"));
    assert_eq!(after.get("new.md"), before.get("old.md"));
    assert!(!after.contains_key("old.md"));
}

#[test]
fn events_buffered_during_rebuild_are_replayed_before_swap() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    let mut expected = Vec::new();
    for index in 0..300 {
        let rel = format!("bulk/note-{index:03}.md");
        write_file(
            root,
            &rel,
            &format!("# Bulk {index}\n\nFiller content for rebuild timing {index}.\n"),
        );
        expected.push(rel);
    }
    let (vault, _) = LiveVault::open(root).unwrap();
    let vault = Arc::new(vault);
    let rebuild_vault = Arc::clone(&vault);
    let rebuild = thread::spawn(move || rebuild_vault.rebuild_atomic());

    let late = "late/late-note.md";
    thread::sleep(std::time::Duration::from_millis(1));
    write_file(root, late, "# Late\n\nArrived during rebuild.\n");
    assert!(
        vault
            .apply_watch_event(VaultWatchEvent::NoteChanged(note_id(late)))
            .unwrap()
    );
    rebuild.join().unwrap().unwrap();

    expected.push(late.to_owned());
    vault
        .with_read(|_store, index, _config| {
            assert_eq!(index.notes().len(), expected.len());
            for rel in &expected {
                assert!(index.get_note(&note_id(rel)).is_some(), "missing {rel}");
            }
            Ok(())
        })
        .unwrap();
}

#[test]
fn path_removed_event_prunes_notes_under_deleted_folder() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "folder/a.md", "# A\n");
    write_file(root, "folder/sub/b.md", "# B\n");
    write_file(root, "keep.md", "# Keep\n");
    let (vault, _) = LiveVault::open(root).unwrap();
    fs::remove_dir_all(root.join("folder")).unwrap();
    assert!(
        vault
            .apply_watch_event(VaultWatchEvent::PathRemoved("folder".to_owned()))
            .unwrap()
    );
    vault
        .with_read(|_store, index, _config| {
            let ids: Vec<&str> = index.notes().keys().map(|id| id.as_str()).collect();
            assert_eq!(ids, vec!["keep.md"]);
            Ok(())
        })
        .unwrap();
}

#[test]
fn note_replaced_by_directory_is_removed_from_index() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "note.md", "# Note\n");
    let (vault, _) = LiveVault::open(root).unwrap();
    fs::remove_file(root.join("note.md")).unwrap();
    fs::create_dir(root.join("note.md")).unwrap();
    assert!(
        vault
            .apply_watch_event(VaultWatchEvent::NoteChanged(note_id("note.md")))
            .unwrap()
    );
    vault
        .with_read(|_store, index, _config| {
            assert!(index.get_note(&note_id("note.md")).is_none());
            Ok(())
        })
        .unwrap();
}
