//! Integration tests for folder creation, listing, moves and unified move entry.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;
use std::path::Path;

use mica_core::{
    MicaError, NoteId, VaultConfig, VaultIndex, VaultStore, audit_vault, move_entry, move_folder,
    plan_move_entry, plan_move_folder,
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

fn open_vault(root: &Path, config: &VaultConfig) -> (VaultStore, VaultIndex) {
    let store = VaultStore::new(root, config).unwrap();
    let (index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    (store, index)
}

fn default_vault(root: &Path) -> (VaultStore, VaultIndex) {
    open_vault(root, &VaultConfig::default())
}

#[test]
fn create_folder_supports_nesting_conflicts_and_rejects_unsafe_paths() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    let (store, _index) = default_vault(root);

    let created = store.create_folder("/notes/daily//").unwrap();
    assert_eq!(created, "notes/daily");
    assert!(root.join("notes/daily").is_dir());
    let parent_conflict = store.create_folder("notes").unwrap_err();
    assert!(matches!(parent_conflict, MicaError::FolderAlreadyExists(ref p) if p == "notes"));

    let conflict = store.create_folder("notes/daily").unwrap_err();
    assert!(
        matches!(conflict, MicaError::FolderAlreadyExists(ref path) if path == "notes/daily"),
        "conflict: {conflict}"
    );

    write_file(root, "plain.md", "# Plain\n");
    let file_conflict = store.create_folder("plain.md").unwrap_err();
    assert!(matches!(file_conflict, MicaError::InvalidOperation(_)));

    for unsafe_path in [
        "",
        ".",
        "..",
        "../escape",
        "notes/../escape",
        ".hidden",
        "a/.git",
    ] {
        let err = store.create_folder(unsafe_path).unwrap_err();
        assert!(
            matches!(err, MicaError::InvalidOperation(_)),
            "path `{unsafe_path}` -> {err}"
        );
    }
    assert!(!root.join("escape").exists());
    assert!(!root.join(".hidden").exists());
}

#[test]
fn list_folders_includes_empty_dirs_and_excludes_hidden_and_ignored() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    let config = VaultConfig {
        ignore: vec!["drafts".to_owned()],
        ..VaultConfig::default()
    };
    write_file(root, "notes/sub/a.md", "# A\n");
    write_file(root, "notes/b.md", "# B\n");
    write_file(root, "drafts/secret.md", "# Secret\n");
    write_file(root, ".mica/state.md", "# State\n");
    write_file(root, ".git/config.md", "# Git\n");
    fs::create_dir_all(root.join("empty/nested")).unwrap();
    fs::create_dir_all(root.join(".hidden")).unwrap();
    let (store, _index) = open_vault(root, &config);

    let folders = store.list_folders().unwrap();
    assert_eq!(folders, vec!["empty", "empty/nested", "notes", "notes/sub"]);
}

#[test]
fn move_folder_rewrites_inbound_and_outbound_links_and_keeps_sibling_links() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(
        root,
        "outside.md",
        "# Outside\n\nSee [[projects/alpha]] and [alpha](projects/alpha.md) and [[beta]].\n",
    );
    write_file(
        root,
        "projects/alpha.md",
        "# Alpha\n\n[[beta]] [beta](sub/beta.md) [outside](../outside.md)\n",
    );
    write_file(
        root,
        "projects/sub/beta.md",
        "# Beta\n\n[[alpha]] [alpha](../alpha.md) [out](../../outside.md)\n",
    );
    let (store, mut index) = default_vault(root);

    let plan = plan_move_folder(&index, &store, "projects", "archive/projects").unwrap();
    assert!(plan.is_folder);
    assert_eq!(plan.from, "projects");
    assert_eq!(plan.to, "archive/projects");
    assert_eq!(plan.moved_notes.len(), 2);
    assert!(plan.ambiguous_blockers.is_empty());
    let alpha_md = plan
        .moved_notes
        .iter()
        .find(|pair| pair.from.as_str() == "projects/alpha.md")
        .unwrap();
    assert_eq!(alpha_md.to.as_str(), "archive/projects/alpha.md");
    assert_eq!(alpha_md.from, NoteId::new("projects/alpha.md").unwrap());
    assert!(!root.join("archive").exists(), "plan must not touch disk");

    let report = move_folder(&store, &mut index, "projects", "archive/projects").unwrap();
    assert_eq!(report.rewritten_links, plan.link_edits.len());
    assert_eq!(report.rewritten_links, 4);
    assert!(root.join("archive/projects/alpha.md").is_file());
    assert!(root.join("archive/projects/sub/beta.md").is_file());
    assert!(!root.join("projects").exists());

    let outside = read_file(root, "outside.md");
    assert!(outside.contains("[[archive/projects/alpha]]"), "{outside}");
    assert!(
        outside.contains("[alpha](archive/projects/alpha.md)"),
        "{outside}"
    );
    assert!(outside.contains("[[beta]]"), "{outside}");

    let alpha = read_file(root, "archive/projects/alpha.md");
    assert!(alpha.contains("[[beta]]"), "{alpha}");
    assert!(alpha.contains("[beta](sub/beta.md)"), "{alpha}");
    assert!(alpha.contains("[outside](../../outside.md)"), "{alpha}");

    let beta = read_file(root, "archive/projects/sub/beta.md");
    assert!(beta.contains("[[alpha]]"), "{beta}");
    assert!(beta.contains("[alpha](../alpha.md)"), "{beta}");
    assert!(beta.contains("[out](../../../outside.md)"), "{beta}");

    let audit = audit_vault(&index, &store).unwrap();
    assert!(audit.broken_links.is_empty(), "{:?}", audit.broken_links);
    assert!(
        audit.ambiguous_links.is_empty(),
        "{:?}",
        audit.ambiguous_links
    );
    let notes = mica_core::list_notes(&index, &mica_core::NoteFilter::default()).unwrap();
    let ids: Vec<String> = notes.iter().map(|n| n.id.as_str().to_owned()).collect();
    assert!(
        ids.contains(&"archive/projects/alpha.md".to_owned()),
        "{ids:?}"
    );
    assert!(!ids.contains(&"projects/alpha.md".to_owned()), "{ids:?}");
    assert_eq!(report.updated_notes.len(), 3);
}

#[test]
fn move_folder_moves_empty_directory_without_edits() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    fs::create_dir_all(root.join("empty/child")).unwrap();
    let (store, mut index) = default_vault(root);

    let report = move_folder(&store, &mut index, "empty", "moved/empty").unwrap();
    assert!(report.is_folder);
    assert!(report.moved_notes.is_empty());
    assert_eq!(report.rewritten_links, 0);
    assert!(report.updated_notes.is_empty());
    assert!(root.join("moved/empty/child").is_dir());
    assert!(!root.join("empty").exists());
}

#[test]
fn move_folder_rejects_invalid_sources_targets_and_self_nesting() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "a/note.md", "# A\n");
    write_file(root, "b/other.md", "# B\n");
    let (store, mut index) = default_vault(root);

    let missing = move_folder(&store, &mut index, "missing", "dest").unwrap_err();
    assert!(matches!(missing, MicaError::FolderNotFound(ref p) if p == "missing"));

    let collision = move_folder(&store, &mut index, "a", "b").unwrap();
    assert_eq!(collision.to, "b-2");
    assert!(!root.join("a/note.md").exists());
    assert!(root.join("b-2/note.md").is_file());

    let nested = move_folder(&store, &mut index, "b-2", "b-2/sub").unwrap_err();
    assert!(matches!(nested, MicaError::InvalidOperation(_)));
    assert!(root.join("b-2/note.md").is_file());
    assert!(!root.join("b-2/sub").exists());

    let same = plan_move_folder(&index, &store, "b-2", "b-2").unwrap_err();
    assert!(matches!(same, MicaError::InvalidOperation(_)));
}

#[test]
fn move_folder_refuses_ambiguous_links_without_touching_disk() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "docs/dup.md", "# Dup Docs\n");
    write_file(root, "docs/keep.md", "# Keep\n");
    write_file(root, "other/dup.md", "# Dup Other\n");
    write_file(root, "source.md", "# Source\n\n[[dup]]\n");
    let (store, mut index) = default_vault(root);
    let source_before = read_file(root, "source.md");

    let plan = plan_move_folder(&index, &store, "docs", "moved").unwrap();
    assert_eq!(plan.ambiguous_blockers.len(), 1);
    assert_eq!(plan.ambiguous_blockers[0].source_id.as_str(), "source.md");

    let err = move_folder(&store, &mut index, "docs", "moved").unwrap_err();
    match err {
        MicaError::AmbiguousRename { from, blockers } => {
            assert_eq!(from.as_str(), "source.md");
            assert_eq!(blockers.len(), 1);
        }
        other => panic!("unexpected error: {other}"),
    }
    assert!(root.join("docs/dup.md").is_file());
    assert!(root.join("docs/keep.md").is_file());
    assert!(!root.join("moved").exists());
    assert_eq!(read_file(root, "source.md"), source_before);
}

#[test]
fn move_entry_moves_note_into_existing_folder_and_rewrites_links() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "Inbox/todo.md", "# Todo\n\n[home](../index.md)\n");
    write_file(root, "Inbox/other.md", "# Other\n");
    write_file(
        root,
        "index.md",
        "# Index\n\n[[todo]] and [todo](Inbox/todo.md)\n",
    );
    fs::create_dir_all(root.join("archive")).unwrap();
    let (store, mut index) = default_vault(root);

    let plan = plan_move_entry(&index, &store, "Inbox/todo.md", "archive").unwrap();
    assert!(!plan.is_folder);
    assert_eq!(plan.from, "Inbox/todo.md");
    assert_eq!(plan.to, "archive/todo.md");
    assert_eq!(plan.moved_notes.len(), 1);
    assert!(!root.join("archive/todo.md").exists());

    let report = move_entry(&store, &mut index, "Inbox/todo.md", "archive").unwrap();
    assert!(!report.is_folder);
    assert_eq!(report.from, "Inbox/todo.md");
    assert_eq!(report.to, "archive/todo.md");
    assert_eq!(report.rewritten_links, 1);
    assert!(root.join("archive/todo.md").is_file());
    assert!(!root.join("Inbox/todo.md").exists());
    let index_note = read_file(root, "index.md");
    assert!(index_note.contains("[[todo]]"), "{index_note}");
    assert!(
        index_note.contains("[todo](archive/todo.md)"),
        "{index_note}"
    );
    let moved = read_file(root, "archive/todo.md");
    assert!(moved.contains("[home](../index.md)"), "{moved}");

    let trailing = move_entry(&store, &mut index, "Inbox/other.md", "archive/").unwrap();
    assert_eq!(trailing.to, "archive/other.md");
    assert!(root.join("archive/other.md").is_file());

    let folder = move_entry(&store, &mut index, "Inbox", "old/Inbox").unwrap();
    assert!(folder.is_folder);
    assert!(root.join("old/Inbox").is_dir());
    assert!(!root.join("Inbox").exists());

    let audit = audit_vault(&index, &store).unwrap();
    assert!(audit.broken_links.is_empty(), "{:?}", audit.broken_links);
}

#[test]
fn move_entry_rejects_invalid_note_ids_and_missing_folders() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "note.md", "# Note\n");
    let (store, mut index) = default_vault(root);

    let err = plan_move_entry(&index, &store, "note", "other.md").unwrap_err();
    assert!(matches!(err, MicaError::InvalidOperation(_)));
    let err = move_entry(&store, &mut index, "missing.md", "to.md").unwrap_err();
    assert!(matches!(
        err,
        MicaError::InvalidOperation(_) | MicaError::NoteNotFound(_)
    ));
    let err = move_folder(&store, &mut index, "missing-dir", "to-dir").unwrap_err();
    assert!(matches!(err, MicaError::FolderNotFound(_)));
}

#[test]
fn folder_move_aborts_when_stale_span_points_to_another_link() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "old/a.md", "# A\n");
    write_file(root, "ref.md", "[a](old/a.md)\n");
    let (store, mut index) = default_vault(root);
    let meta = fs::metadata(root.join("ref.md")).unwrap();
    let original_mtime = meta.modified().unwrap();
    fs::write(root.join("ref.md"), "[a](old/x.md)\n").unwrap();
    let file = fs::OpenOptions::new()
        .write(true)
        .open(root.join("ref.md"))
        .unwrap();
    file.set_modified(original_mtime).unwrap();
    let sync = index.sync(&store).unwrap();
    assert_eq!(sync.updated, 0);

    let err = move_folder(&store, &mut index, "old", "new").unwrap_err();
    assert!(matches!(err, MicaError::InvalidOperation(_)), "{err}");
    assert!(err.to_string().contains("stale link span"), "{err}");
    assert_eq!(read_file(root, "ref.md"), "[a](old/x.md)\n");
    assert!(root.join("old/a.md").is_file());
    assert!(!root.join("new").exists());
}

#[cfg(unix)]
#[test]
fn folder_move_rolls_back_when_reference_write_fails() {
    use std::os::unix::fs::PermissionsExt;

    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "old/a.md", "# A\n");
    write_file(root, "refs/ref.md", "[a](../old/a.md)\n");
    let refs = root.join("refs");
    fs::set_permissions(&refs, fs::Permissions::from_mode(0o555)).unwrap();
    let (store, mut index) = default_vault(root);

    let err = move_folder(&store, &mut index, "old", "new").unwrap_err();
    fs::set_permissions(&refs, fs::Permissions::from_mode(0o755)).unwrap();
    assert!(matches!(err, MicaError::Io { .. }), "{err}");
    assert_eq!(read_file(root, "old/a.md"), "# A\n");
    assert!(!root.join("new").exists());
    assert_eq!(read_file(root, "refs/ref.md"), "[a](../old/a.md)\n");
    assert_eq!(fs::read_dir(root.join("refs")).unwrap().count(), 1);
}
