//! Integration tests for soft-delete trash operations.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;
use std::path::{Path, PathBuf};

use mica_core::{
    GraphOptions, LinkResolution, MicaError, NoteId, TrashEntry, TrashItemKind, VaultConfig,
    VaultIndex, VaultStore, empty_trash, export_graph, list_trash, list_trash_with_diagnostics,
    outgoing_links, purge_trash_entry, restore_trash_entry, trash_folder, trash_note,
    validate_trash_id,
};
use tempfile::TempDir;

fn write_file(root: &Path, rel: &str, content: &str) {
    let path = root.join(rel);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(&path, content).unwrap();
}

fn read_file(root: &Path, rel: &str) -> String {
    fs::read_to_string(root.join(rel)).unwrap()
}

fn note_id(raw: &str) -> NoteId {
    NoteId::new(raw).unwrap()
}

fn open_vault(root: &Path) -> (VaultStore, VaultIndex) {
    let config = VaultConfig::default();
    let store = VaultStore::new(root, &config).unwrap();
    let (index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    (store, index)
}

fn trash_dir(root: &Path) -> PathBuf {
    root.join(".mica").join("trash")
}

fn linked_fixture(root: &Path) {
    write_file(
        root,
        "target.md",
        "---\ntitle: Target Title\ntags: [alpha]\n---\n\n# Target Title\n\nBody.\n",
    );
    write_file(
        root,
        "source.md",
        "# Source\n\nSee [[target]] and [Target](target.md).\n",
    );
}

#[test]
fn trash_moves_note_with_meta_and_leaves_other_notes_untouched() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    linked_fixture(root);
    let (store, mut index) = open_vault(root);
    let source_before = read_file(root, "source.md");
    let target = note_id("target.md");
    assert_eq!(index.backlinks(&target).len(), 2);

    let report = trash_note(&store, &mut index, &target).unwrap();
    assert_eq!(report.backlink_count, 2);
    assert_eq!(report.entry.original_path, "target.md");
    assert_eq!(report.entry.kind, TrashItemKind::Note);
    assert_eq!(report.entry.title.as_deref(), Some("Target Title"));
    assert!(report.entry.deleted_at.ends_with('Z'));
    assert!(validate_trash_id(&report.entry.id).is_ok());

    let entry_dir = trash_dir(root).join(&report.entry.id);
    assert!(entry_dir.join("content").is_file());
    assert!(!root.join("target.md").exists());
    let meta_text = read_file(root, &format!(".mica/trash/{}/meta.json", report.entry.id));
    let meta: TrashEntry = serde_json::from_str(&meta_text).unwrap();
    assert_eq!(meta, report.entry);

    // Other notes keep their raw text; links simply become broken.
    assert_eq!(read_file(root, "source.md"), source_before);
    let links = outgoing_links(&index, &note_id("source.md")).unwrap();
    assert_eq!(links.len(), 2);
    assert!(
        links
            .iter()
            .all(|link| link.resolution == LinkResolution::Broken)
    );
    assert!(index.get_note(&target).is_none());
    assert!(index.backlinks(&target).is_empty());

    // Trash contents stay out of the index and graph.
    let (rebuilt, _) = VaultIndex::build(&store, VaultConfig::default().search.tokenizer).unwrap();
    assert!(
        rebuilt
            .notes()
            .keys()
            .all(|id| !id.as_str().contains(".mica"))
    );
    assert!(rebuilt.get_note(&target).is_none());
    let graph = export_graph(&index, &GraphOptions::default()).unwrap();
    assert!(graph.nodes.iter().all(|node| node.id != "target.md"));
    assert!(graph.nodes.iter().all(|node| !node.id.contains(".mica")));
}

#[test]
fn list_trash_sorts_newest_first_by_deleted_at_then_id() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "a.md", "# A\n");
    write_file(root, "b.md", "# B\n");
    let (store, mut index) = open_vault(root);
    let first = trash_note(&store, &mut index, &note_id("a.md")).unwrap();
    let second = trash_note(&store, &mut index, &note_id("b.md")).unwrap();
    assert_eq!(list_trash(&store).unwrap().len(), 2);

    let first_meta = trash_dir(root).join(&first.entry.id).join("meta.json");
    let second_meta = trash_dir(root).join(&second.entry.id).join("meta.json");
    let mut first_entry: TrashEntry = serde_json::from_str(&read_file(
        root,
        &format!(".mica/trash/{}/meta.json", first.entry.id),
    ))
    .unwrap();
    let mut second_entry: TrashEntry = serde_json::from_str(&read_file(
        root,
        &format!(".mica/trash/{}/meta.json", second.entry.id),
    ))
    .unwrap();
    first_entry.deleted_at = "2026-01-01T00:00:00Z".to_owned();
    second_entry.deleted_at = "2026-01-02T00:00:00Z".to_owned();
    fs::write(&first_meta, serde_json::to_string(&first_entry).unwrap()).unwrap();
    fs::write(&second_meta, serde_json::to_string(&second_entry).unwrap()).unwrap();

    let entries = list_trash(&store).unwrap();
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0].id, second.entry.id);
    assert_eq!(entries[1].id, first.entry.id);

    // Equal deleted_at falls back to descending id order.
    second_entry.deleted_at = first_entry.deleted_at.clone();
    fs::write(&first_meta, serde_json::to_string(&first_entry).unwrap()).unwrap();
    fs::write(&second_meta, serde_json::to_string(&second_entry).unwrap()).unwrap();
    let entries = list_trash(&store).unwrap();
    let mut expected = vec![first.entry.id.clone(), second.entry.id.clone()];
    expected.sort_by(|left, right| right.cmp(left));
    let actual: Vec<String> = entries.into_iter().map(|entry| entry.id).collect();
    assert_eq!(actual, expected);

    // Missing trash directory lists as empty.
    let empty = TempDir::new().unwrap();
    let (empty_store, _) = open_vault(empty.path());
    assert!(list_trash(&empty_store).unwrap().is_empty());
}

#[test]
fn list_trash_derives_summary_from_trashed_content() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(
        root,
        "note.md",
        "---\ntitle: My Note\ntags: [alpha]\n---\n\n# My Note\n\nFirst **paragraph** here.\n",
    );
    write_file(root, "folder/one.md", "# One\n");
    write_file(root, "folder/two.md", "# Two\n");
    let (store, mut index) = open_vault(root);
    trash_note(&store, &mut index, &note_id("note.md")).unwrap();
    trash_folder(&store, &mut index, "folder").unwrap();

    let entries = list_trash(&store).unwrap();
    let note = entries.iter().find(|e| e.original_path == "note.md").unwrap();
    // Frontmatter, Markdown markers, and the repeated title are gone.
    assert_eq!(note.summary.as_deref(), Some("First paragraph here."));
    let folder = entries.iter().find(|e| e.original_path == "folder").unwrap();
    assert_eq!(folder.summary.as_deref(), Some("one · two"));

    // Summary is derived at list time, never persisted in meta.json.
    let meta = read_file(root, &format!(".mica/trash/{}/meta.json", note.id));
    assert!(!meta.contains("summary"));
}

#[test]
fn restore_returns_note_to_original_path_and_resolves_backlinks() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    linked_fixture(root);
    let (store, mut index) = open_vault(root);
    let target = note_id("target.md");
    let original = read_file(root, "target.md");
    let entry_id = trash_note(&store, &mut index, &target).unwrap().entry.id;

    let report = restore_trash_entry(&store, &mut index, &entry_id).unwrap();
    assert_eq!(report.id, entry_id);
    assert_eq!(report.restored_path, "target.md");
    assert_eq!(report.kind, TrashItemKind::Note);
    assert_eq!(read_file(root, "target.md"), original);
    assert!(!trash_dir(root).join(&entry_id).exists());
    assert!(list_trash(&store).unwrap().is_empty());
    assert!(index.get_note(&target).is_some());
    assert_eq!(index.backlinks(&target).len(), 2);
    let links = outgoing_links(&index, &note_id("source.md")).unwrap();
    assert!(links.iter().all(|link| {
        matches!(&link.resolution, LinkResolution::Resolved { target: found, .. } if *found == target)
    }));
}

#[test]
fn restore_reports_conflict_when_destination_exists() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "target.md", "# Original\n");
    let (store, mut index) = open_vault(root);
    let entry_id = trash_note(&store, &mut index, &note_id("target.md"))
        .unwrap()
        .entry
        .id;
    write_file(root, "target.md", "# Blocking\n");

    let err = restore_trash_entry(&store, &mut index, &entry_id).unwrap_err();
    match err {
        MicaError::TrashRestoreConflict { id, path } => {
            assert_eq!(id, entry_id);
            assert_eq!(path, "target.md");
        }
        other => panic!("unexpected error: {other}"),
    }
    assert_eq!(read_file(root, "target.md"), "# Blocking\n");
    assert!(trash_dir(root).join(&entry_id).join("content").is_file());
    assert_eq!(list_trash(&store).unwrap().len(), 1);
}

#[test]
fn restore_folder_moves_tree_back_and_reindexes_notes() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "folder/one.md", "# One\n");
    let (store, mut index) = open_vault(root);
    let entry_dir = trash_dir(root).join("manual-folder");
    fs::create_dir_all(&entry_dir).unwrap();
    fs::rename(root.join("folder"), entry_dir.join("content")).unwrap();
    let entry = TrashEntry {
        id: "manual-folder".to_owned(),
        original_path: "folder".to_owned(),
        kind: TrashItemKind::Folder,
        deleted_at: "2026-01-01T00:00:00Z".to_owned(),
        title: None,
        summary: None,
    };
    fs::write(
        entry_dir.join("meta.json"),
        serde_json::to_string(&entry).unwrap(),
    )
    .unwrap();
    index.sync(&store).unwrap();
    assert!(index.get_note(&note_id("folder/one.md")).is_none());

    let report = restore_trash_entry(&store, &mut index, "manual-folder").unwrap();
    assert_eq!(report.kind, TrashItemKind::Folder);
    assert_eq!(report.restored_path, "folder");
    assert_eq!(read_file(root, "folder/one.md"), "# One\n");
    assert!(index.get_note(&note_id("folder/one.md")).is_some());
    assert!(list_trash(&store).unwrap().is_empty());
}

#[test]
fn purge_and_empty_remove_entries_permanently() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "a.md", "# A\n");
    write_file(root, "b.md", "# B\n");
    write_file(root, "c.md", "# C\n");
    let (store, mut index) = open_vault(root);
    let a = trash_note(&store, &mut index, &note_id("a.md"))
        .unwrap()
        .entry;
    let b = trash_note(&store, &mut index, &note_id("b.md"))
        .unwrap()
        .entry;
    let c = trash_note(&store, &mut index, &note_id("c.md"))
        .unwrap()
        .entry;

    let purged = purge_trash_entry(&store, &a.id).unwrap();
    assert_eq!(purged, a);
    assert!(!trash_dir(root).join(&a.id).exists());
    assert_eq!(list_trash(&store).unwrap().len(), 2);
    assert!(matches!(
        purge_trash_entry(&store, &a.id),
        Err(MicaError::TrashEntryNotFound(id)) if id == a.id
    ));

    let report = empty_trash(&store).unwrap();
    assert_eq!(report.removed_count, 2);
    assert!(list_trash(&store).unwrap().is_empty());
    assert!(!trash_dir(root).join(&b.id).exists());
    assert!(!trash_dir(root).join(&c.id).exists());
    assert_eq!(empty_trash(&store).unwrap().removed_count, 0);
}

#[test]
fn invalid_ids_and_missing_entries_return_typed_errors() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    let (store, mut index) = open_vault(root);

    for bad in ["../x", "a/b", "..", "", "a b"] {
        assert!(
            matches!(
                restore_trash_entry(&store, &mut index, bad),
                Err(MicaError::InvalidOperation(_))
            ),
            "restore should reject {bad:?}"
        );
        assert!(
            matches!(
                purge_trash_entry(&store, bad),
                Err(MicaError::InvalidOperation(_))
            ),
            "purge should reject {bad:?}"
        );
    }
    assert!(matches!(
        restore_trash_entry(&store, &mut index, "missing"),
        Err(MicaError::TrashEntryNotFound(id)) if id == "missing"
    ));
    assert!(matches!(
        purge_trash_entry(&store, "missing"),
        Err(MicaError::TrashEntryNotFound(id)) if id == "missing"
    ));
    assert!(matches!(
        trash_note(&store, &mut index, &note_id("nope.md")),
        Err(MicaError::NoteNotFound(id)) if id == note_id("nope.md")
    ));
}

#[test]
fn list_trash_skips_corrupt_meta_and_reports_diagnostic() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "good.md", "# Good\n");
    let (store, mut index) = open_vault(root);
    let entry = trash_note(&store, &mut index, &note_id("good.md")).unwrap();
    let bad_dir = trash_dir(root).join("corrupt-entry");
    fs::create_dir_all(&bad_dir).unwrap();
    fs::write(bad_dir.join("meta.json"), "{not valid json").unwrap();

    let entries = list_trash(&store).unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].id, entry.entry.id);
    let (entries, diagnostics) = list_trash_with_diagnostics(&store).unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(diagnostics.len(), 1);
    assert!(
        diagnostics[0].path.contains("corrupt-entry"),
        "{diagnostics:?}"
    );
    assert!(!diagnostics[0].message.is_empty());
}

#[test]
fn list_trash_reports_missing_meta_diagnostic() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    let (store, _index) = open_vault(root);
    fs::create_dir_all(trash_dir(root).join("no-meta")).unwrap();
    let (entries, diagnostics) = list_trash_with_diagnostics(&store).unwrap();
    assert!(entries.is_empty());
    assert!(
        diagnostics
            .iter()
            .any(|d| d.path.contains("no-meta") && d.message.contains("meta")),
        "{diagnostics:?}"
    );
}

#[cfg(unix)]
#[test]
fn restore_folder_rejects_hidden_paths_and_symlink_escape() {
    use std::os::unix::fs::symlink;

    let dir = TempDir::new().unwrap();
    let root = dir.path();
    let outside = TempDir::new().unwrap();
    symlink(outside.path(), root.join("linked")).unwrap();
    let (store, mut index) = open_vault(root);
    for (id, original) in [("hidden", ".hidden/x"), ("escape", "linked/restored")] {
        let entry_dir = trash_dir(root).join(id);
        fs::create_dir_all(entry_dir.join("content")).unwrap();
        let entry = TrashEntry {
            id: id.to_owned(),
            original_path: original.to_owned(),
            kind: TrashItemKind::Folder,
            deleted_at: "2026-01-01T00:00:00Z".to_owned(),
            title: None,
            summary: None,
        };
        fs::write(
            entry_dir.join("meta.json"),
            serde_json::to_string(&entry).unwrap(),
        )
        .unwrap();
    }
    assert!(matches!(
        restore_trash_entry(&store, &mut index, "hidden"),
        Err(MicaError::InvalidOperation(_))
    ));
    assert!(matches!(
        restore_trash_entry(&store, &mut index, "escape"),
        Err(MicaError::PathOutsideVault(_))
    ));
    assert!(!outside.path().join("restored").exists());
}
