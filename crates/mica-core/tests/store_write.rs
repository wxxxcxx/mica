//! Public-API tests for atomic note writes, moves, deletes and path containment.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;
use std::path::Path;

use mica_core::{MicaError, NoteId, VaultConfig, VaultStore};
use tempfile::TempDir;

fn vault_store(dir: &TempDir) -> VaultStore {
    VaultStore::new(dir.path(), &VaultConfig::default()).unwrap()
}

fn note_id(raw: &str) -> NoteId {
    NoteId::new(raw).unwrap()
}

fn entry_names(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

#[test]
fn create_note_atomic_writes_nested_note_and_rejects_duplicates() {
    let dir = TempDir::new().unwrap();
    let store = vault_store(&dir);
    let id = note_id("notes/deep/second.md");

    let path = store.create_note_atomic(&id, "# Second\n").unwrap();
    assert_eq!(path, store.root().join("notes/deep/second.md"));
    assert_eq!(fs::read_to_string(&path).unwrap(), "# Second\n");

    let err = store.create_note_atomic(&id, "other").unwrap_err();
    assert!(matches!(err, MicaError::NoteAlreadyExists(existing) if existing == id));
    assert_eq!(fs::read_to_string(&path).unwrap(), "# Second\n");
}

#[test]
fn write_note_atomic_overwrites_content_without_leaving_temp_files() {
    let dir = TempDir::new().unwrap();
    let store = vault_store(&dir);
    let id = note_id("notes/entry.md");

    let first = store.write_note_atomic(&id, "first").unwrap();
    assert_eq!(first, store.root().join("notes/entry.md"));
    assert_eq!(fs::read_to_string(&first).unwrap(), "first");

    let second = store.write_note_atomic(&id, "second").unwrap();
    assert_eq!(second, first);
    assert_eq!(fs::read_to_string(&second).unwrap(), "second");
    assert_eq!(
        entry_names(&store.root().join("notes")),
        vec!["entry.md".to_owned()]
    );
}

#[test]
fn move_note_moves_across_directories_and_creates_parents() {
    let dir = TempDir::new().unwrap();
    let store = vault_store(&dir);
    let from = note_id("Inbox/draft.md");
    store.create_note_atomic(&from, "body").unwrap();

    let to = note_id("archive/2024/draft.md");
    let moved = store.move_note(&from, &to).unwrap();
    assert_eq!(moved, store.root().join("archive/2024/draft.md"));
    assert_eq!(fs::read_to_string(&moved).unwrap(), "body");
    assert!(!store.root().join("Inbox/draft.md").exists());
}

#[test]
fn move_note_rejects_missing_source_and_existing_destination() {
    let dir = TempDir::new().unwrap();
    let store = vault_store(&dir);
    let missing = note_id("missing.md");
    let err = store.move_note(&missing, &note_id("moved.md")).unwrap_err();
    assert!(matches!(err, MicaError::NoteNotFound(id) if id == missing));

    let from = note_id("from.md");
    let to = note_id("to.md");
    store.create_note_atomic(&from, "from").unwrap();
    store.create_note_atomic(&to, "to").unwrap();
    let conflict = store.move_note(&from, &to).unwrap_err();
    assert!(matches!(conflict, MicaError::NoteAlreadyExists(id) if id == to));
    assert_eq!(
        fs::read_to_string(store.root().join("from.md")).unwrap(),
        "from"
    );
    assert_eq!(
        fs::read_to_string(store.root().join("to.md")).unwrap(),
        "to"
    );
}

#[test]
fn delete_note_removes_file_and_reports_missing_notes() {
    let dir = TempDir::new().unwrap();
    let store = vault_store(&dir);
    let id = note_id("notes/gone.md");
    let path = store.create_note_atomic(&id, "bye").unwrap();

    store.delete_note(&id).unwrap();
    assert!(!path.exists());

    let err = store.delete_note(&id).unwrap_err();
    assert!(matches!(err, MicaError::NoteNotFound(missing) if missing == id));
}

#[test]
fn hidden_and_ignored_segments_are_rejected() {
    let dir = TempDir::new().unwrap();
    let store = vault_store(&dir);
    let rejected = [
        ".git/x.md",
        ".hidden/x.md",
        "node_modules/x.md",
        "target/x.md",
        "notes/.mica/x.md",
    ];
    for raw in rejected {
        let id = note_id(raw);
        let attempts: [Result<(), MicaError>; 3] = [
            store.create_note_atomic(&id, "x").map(|_| ()),
            store.write_note_atomic(&id, "x").map(|_| ()),
            store.delete_note(&id),
        ];
        for attempt in attempts {
            assert!(
                matches!(attempt, Err(MicaError::InvalidOperation(_))),
                "expected InvalidOperation for {raw}"
            );
        }
        assert!(!dir.path().join(raw).exists());
    }
}

#[test]
fn note_ids_with_parent_or_root_components_are_rejected() {
    let dir = TempDir::new().unwrap();
    let store = vault_store(&dir);
    let parent: NoteId = serde_json::from_str("\"../escape.md\"").unwrap();
    let root: NoteId = serde_json::from_str("\"/etc/escape.md\"").unwrap();
    let empty: NoteId = serde_json::from_str("\"\"").unwrap();

    for id in [parent, root, empty] {
        let write_err = store.write_note_atomic(&id, "x").unwrap_err();
        assert!(matches!(write_err, MicaError::InvalidOperation(_)));
        let create_err = store.create_note_atomic(&id, "x").unwrap_err();
        assert!(matches!(create_err, MicaError::InvalidOperation(_)));
        let delete_err = store.delete_note(&id).unwrap_err();
        assert!(matches!(delete_err, MicaError::InvalidOperation(_)));
    }
}

#[cfg(unix)]
#[test]
fn write_rejects_symlinked_directory_escaping_the_vault() {
    use std::os::unix::fs::symlink;

    let vault = TempDir::new().unwrap();
    let outside = TempDir::new().unwrap();
    let store = vault_store(&vault);
    symlink(outside.path(), vault.path().join("linked")).unwrap();

    let id = note_id("linked/note.md");
    assert!(matches!(
        store.write_note_atomic(&id, "leak"),
        Err(MicaError::PathOutsideVault(_))
    ));
    assert!(matches!(
        store.create_note_atomic(&id, "leak"),
        Err(MicaError::PathOutsideVault(_))
    ));
    assert!(matches!(
        store.delete_note(&id),
        Err(MicaError::PathOutsideVault(_))
    ));
    assert!(!outside.path().join("note.md").exists());
}

#[cfg(unix)]
#[test]
fn write_rejects_symlinked_file_escaping_the_vault() {
    use std::os::unix::fs::symlink;

    let vault = TempDir::new().unwrap();
    let outside = TempDir::new().unwrap();
    let secret = outside.path().join("secret.md");
    fs::write(&secret, "outside").unwrap();
    let store = vault_store(&vault);
    symlink(&secret, vault.path().join("leak.md")).unwrap();

    let id = note_id("leak.md");
    assert!(matches!(
        store.write_note_atomic(&id, "hacked"),
        Err(MicaError::PathOutsideVault(_))
    ));
    assert!(matches!(
        store.create_note_atomic(&id, "hacked"),
        Err(MicaError::PathOutsideVault(_))
    ));
    assert!(matches!(
        store.delete_note(&id),
        Err(MicaError::PathOutsideVault(_))
    ));
    assert_eq!(fs::read_to_string(&secret).unwrap(), "outside");
}

#[cfg(unix)]
#[test]
fn write_follows_symlinks_that_stay_inside_the_vault() {
    use std::os::unix::fs::symlink;

    let vault = TempDir::new().unwrap();
    let store = vault_store(&vault);
    let real = vault.path().join("real");
    fs::create_dir_all(&real).unwrap();
    symlink(&real, vault.path().join("alias")).unwrap();

    let id = note_id("alias/note.md");
    let path = store.write_note_atomic(&id, "inside").unwrap();
    assert_eq!(path, store.root().join("alias/note.md"));
    assert_eq!(fs::read_to_string(real.join("note.md")).unwrap(), "inside");
}

#[cfg(unix)]
#[test]
fn write_rejects_dangling_symlink_pointing_outside() {
    use std::os::unix::fs::symlink;

    let vault = TempDir::new().unwrap();
    let outside = TempDir::new().unwrap();
    let store = vault_store(&vault);
    let target = outside.path().join("missing.md");
    symlink(&target, vault.path().join("dangling.md")).unwrap();

    let id = note_id("dangling.md");
    assert!(matches!(
        store.write_note_atomic(&id, "safe"),
        Err(MicaError::PathOutsideVault(_))
    ));
    assert!(!target.exists());
    assert!(
        fs::symlink_metadata(vault.path().join("dangling.md"))
            .unwrap()
            .file_type()
            .is_symlink()
    );
}

#[cfg(unix)]
#[test]
fn write_preserves_existing_permissions_and_new_files_default_to_0644() {
    use std::os::unix::fs::PermissionsExt;

    let dir = TempDir::new().unwrap();
    let store = vault_store(&dir);
    let id = note_id("perm.md");
    let path = store.write_note_atomic(&id, "first").unwrap();
    assert_eq!(
        fs::metadata(&path).unwrap().permissions().mode() & 0o777,
        0o644
    );

    fs::set_permissions(&path, fs::Permissions::from_mode(0o640)).unwrap();
    store.write_note_atomic(&id, "second").unwrap();
    assert_eq!(
        fs::metadata(&path).unwrap().permissions().mode() & 0o777,
        0o640
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), "second");
    let names: Vec<String> = entry_names(dir.path())
        .into_iter()
        .filter(|name| name != ".mica")
        .collect();
    assert_eq!(names, vec!["perm.md"]);
}
