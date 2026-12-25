//! Unit tests for LiveVault rebuild and config update behavior.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;

use tempfile::TempDir;

use super::*;

fn note(raw: &str) -> NoteId {
    NoteId::new(raw).unwrap()
}

#[test]
fn finish_rebuild_replays_buffered_events_before_swap() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    fs::write(root.join("seed.md"), "# Seed\n").unwrap();
    let (vault, _) = LiveVault::open(root).unwrap();
    let store = vault.store.read().unwrap().clone();
    let tokenizer = vault.config().unwrap().search.tokenizer;
    let (index, report) = VaultIndex::build(&store, tokenizer).unwrap();

    fs::write(root.join("late.md"), "# Late\n").unwrap();
    let buffered = vec![PendingEvent::NoteChanged(note("late.md"))];
    *vault.pending_events.lock().unwrap() = Some(buffered);
    let guard = PendingGuard::new(&vault.pending_events);
    vault.finish_rebuild(index, &store, report, guard).unwrap();

    vault
        .with_read(|_store, index, _config| {
            assert!(index.get_note(&note("late.md")).is_some());
            Ok(())
        })
        .unwrap();
    assert!(vault.pending_events.lock().unwrap().is_none());
}

#[test]
fn pending_guard_clears_buffer_when_rebuild_fails() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    fs::write(root.join("seed.md"), "# Seed\n").unwrap();
    let (vault, _) = LiveVault::open(root).unwrap();
    vault
        .fail_next_rebuild
        .store(true, std::sync::atomic::Ordering::SeqCst);

    assert!(vault.rebuild_atomic().is_err());
    assert!(vault.pending_events.lock().unwrap().is_none());
    vault
        .with_read(|_store, index, _config| {
            assert_eq!(index.notes().len(), 1);
            Ok(())
        })
        .unwrap();
}

#[test]
fn failed_sync_keeps_index_and_sets_needs_rebuild_until_recovery() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    fs::write(root.join("seed.md"), "# Seed\n").unwrap();
    let (vault, _) = LiveVault::open(root).unwrap();
    fs::write(root.join("seed.md"), "# Changed\n").unwrap();
    let current = vault.current.load_full();
    let store = vault.store.read().unwrap().clone();
    {
        let mut index = current.write().unwrap();
        index.fail_next_sync = Some("injected read failure".to_owned());
        let err = index.sync(&store).unwrap_err();
        assert!(err.to_string().contains("injected read failure"));
        assert_eq!(index.notes()[&note("seed.md")].summary.title, "Seed");
        assert!(index.needs_rebuild());
    }
    assert!(vault.index_status().unwrap().needs_rebuild);
    {
        let mut index = current.write().unwrap();
        index.sync(&store).unwrap();
        assert_eq!(index.notes()[&note("seed.md")].summary.title, "Changed");
        assert!(!index.needs_rebuild());
    }
    assert!(!vault.index_status().unwrap().needs_rebuild);
}

#[test]
fn update_config_failure_leaves_file_and_memory_unchanged() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    fs::write(root.join("seed.md"), "# Seed\n").unwrap();
    let (vault, _) = LiveVault::open(root).unwrap();
    vault
        .fail_next_reload
        .store(true, std::sync::atomic::Ordering::SeqCst);
    let patch = VaultConfigPatch {
        attachments: Some(crate::config::AttachmentsConfigPatch {
            directory: Some("files".to_owned()),
            ..Default::default()
        }),
        ..VaultConfigPatch::default()
    };
    let err = vault.update_config(patch).unwrap_err();
    assert!(err.to_string().contains("injected reload failure"), "{err}");
    assert!(!root.join(".mica.toml").exists());
    assert!(!root.join(".mica/config.toml").exists());
    assert_eq!(vault.config().unwrap().attachments.directory, "Assets");
    assert_eq!(vault.index_status().unwrap().note_count, 1);
}

#[test]
fn config_reload_failure_is_diagnostic_and_retries_on_next_event() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    fs::write(root.join("seed.md"), "# Seed\n").unwrap();
    let (vault, _) = LiveVault::open(root).unwrap();
    fs::create_dir_all(root.join(".mica")).unwrap();
    fs::write(
        root.join(".mica/config.toml"),
        "frontmatter_format = \"bogus\"\n",
    )
    .unwrap();
    assert!(
        vault
            .apply_watch_event(VaultWatchEvent::ConfigChanged)
            .is_err()
    );
    let status = vault.index_status().unwrap();
    assert!(
        status
            .diagnostics
            .iter()
            .any(|d| d.path == ".mica/config.toml")
    );
    fs::write(root.join(".mica/config.toml"), "ignore = []\n").unwrap();
    assert!(
        vault
            .apply_watch_event(VaultWatchEvent::RescanRequired)
            .is_ok()
    );
    let status = vault.index_status().unwrap();
    assert!(
        status
            .diagnostics
            .iter()
            .all(|d| d.path != ".mica/config.toml")
    );
}

#[test]
fn rescan_required_sync_failure_keeps_needs_rebuild_then_auto_recovers() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    fs::write(root.join("seed.md"), "# Seed\n").unwrap();
    let (vault, _) = LiveVault::open(root).unwrap();
    fs::write(root.join("fresh.md"), "# Fresh\n\nUnique recovery token.\n").unwrap();
    {
        let current = vault.current.load_full();
        let mut index = current.write().unwrap();
        index.fail_next_sync = Some("injected rescan failure".to_owned());
    }

    let err = vault
        .apply_watch_event(VaultWatchEvent::RescanRequired)
        .unwrap_err();
    assert!(err.to_string().contains("injected rescan failure"), "{err}");
    let status = vault.index_status().unwrap();
    assert!(status.needs_rebuild);
    assert_eq!(status.note_count, 1);

    assert!(
        vault
            .apply_watch_event(VaultWatchEvent::RescanRequired)
            .unwrap()
    );
    let status = vault.index_status().unwrap();
    assert!(!status.needs_rebuild);
    assert_eq!(status.note_count, 2);
    vault
        .with_read(|_store, index, _config| {
            assert!(index.get_note(&note("fresh.md")).is_some());
            Ok(())
        })
        .unwrap();
}

#[test]
fn ensure_destructive_ready_syncs_needs_rebuild_and_rejects_sync_failure() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    fs::write(root.join("seed.md"), "# Seed\n").unwrap();
    let config = VaultConfig::default();
    let store = VaultStore::new(root, &config).unwrap();
    let (mut index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();

    fs::write(root.join("later.md"), "# Later\n").unwrap();
    index.fail_next_sync = Some("injected stale failure".to_owned());
    assert!(index.sync(&store).is_err());
    assert!(index.needs_rebuild());

    index.fail_next_sync = Some("injected destructive failure".to_owned());
    let err = index.ensure_destructive_ready(&store).unwrap_err();
    assert!(err.to_string().contains("injected destructive failure"));
    assert!(index.needs_rebuild());
    assert!(index.get_note(&note("later.md")).is_none());

    index.ensure_destructive_ready(&store).unwrap();
    assert!(!index.needs_rebuild());
    assert!(index.get_note(&note("later.md")).is_some());
}
