//! Integration tests for attachment storage, listing, safe reads and protected deletion.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;
use std::path::Path;

use mica_core::{
    MicaError, NoteId, VaultConfig, VaultIndex, VaultStore, cleanup_orphan_attachments,
    delete_attachment, list_attachments, list_orphan_attachments, read_asset_bytes,
    save_attachment, trash_note,
};
use tempfile::TempDir;

fn write_file(root: &Path, rel: &str, content: &str) {
    let path = root.join(rel);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(&path, content).unwrap();
}

fn open_vault(root: &Path) -> (VaultStore, VaultIndex) {
    let config = VaultConfig::default();
    let store = VaultStore::new(root, &config).unwrap();
    let (index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    (store, index)
}

fn note_id(raw: &str) -> NoteId {
    NoteId::new(raw).unwrap()
}

#[test]
fn save_preserves_names_adds_suffixes_and_handles_unnamed_pastes() {
    let dir = TempDir::new().unwrap();
    let config = VaultConfig::default();
    let store = VaultStore::new(dir.path(), &config).unwrap();

    let first = save_attachment(
        &store,
        &config,
        Some("photo.png"),
        Some("image/png"),
        b"one",
    )
    .unwrap();
    assert_eq!(first.path, "Assets/photo.png");
    assert_eq!(first.filename, "photo.png");
    assert_eq!(first.size, 3);
    let second = save_attachment(
        &store,
        &config,
        Some("photo.png"),
        Some("image/png"),
        b"two",
    )
    .unwrap();
    assert_eq!(second.path, "Assets/photo-2.png");
    assert_eq!(second.filename, "photo-2.png");
    let third = save_attachment(&store, &config, Some("photo.png"), None, b"three").unwrap();
    assert_eq!(third.path, "Assets/photo-3.png");
    assert_eq!(
        fs::read(dir.path().join("Assets/photo.png")).unwrap(),
        b"one"
    );
    assert_eq!(
        fs::read(dir.path().join("Assets/photo-3.png")).unwrap(),
        b"three"
    );

    // Extension-less collisions keep incrementing the bare stem.
    let bare = save_attachment(&store, &config, Some("README"), None, b"a").unwrap();
    assert_eq!(bare.path, "Assets/README");
    let bare2 = save_attachment(&store, &config, Some("README"), None, b"b").unwrap();
    assert_eq!(bare2.path, "Assets/README-2");

    // Unnamed paste uploads derive a timestamped name from the content type.
    let paste = save_attachment(&store, &config, None, Some("image/png"), b"png").unwrap();
    assert!(paste.filename.starts_with("paste-"), "{}", paste.filename);
    assert!(paste.filename.ends_with(".png"), "{}", paste.filename);
    let stamp = paste
        .filename
        .trim_start_matches("paste-")
        .trim_end_matches(".png");
    let (date, time) = stamp.split_once('-').unwrap();
    assert_eq!(date.len(), 8, "{}", paste.filename);
    assert!(
        date.chars().all(|c| c.is_ascii_digit()),
        "{}",
        paste.filename
    );
    assert_eq!(time.len(), 6, "{}", paste.filename);
    assert!(
        time.chars().all(|c| c.is_ascii_digit()),
        "{}",
        paste.filename
    );
    assert_eq!(paste.path, format!("Assets/{}", paste.filename));
    assert!(dir.path().join(&paste.path).is_file());

    let paste_pdf = save_attachment(
        &store,
        &config,
        Some("   "),
        Some("application/pdf"),
        b"pdf",
    )
    .unwrap();
    assert!(
        paste_pdf.filename.ends_with(".pdf"),
        "{}",
        paste_pdf.filename
    );
    let paste_bin = save_attachment(
        &store,
        &config,
        None,
        Some("application/octet-stream"),
        b"x",
    )
    .unwrap();
    assert!(
        paste_bin.filename.ends_with(".bin"),
        "{}",
        paste_bin.filename
    );
}

#[test]
fn save_sanitizes_dangerous_filenames() {
    let dir = TempDir::new().unwrap();
    let config = VaultConfig::default();
    let store = VaultStore::new(dir.path(), &config).unwrap();

    let report = save_attachment(
        &store,
        &config,
        Some("../../evil\x00name.png"),
        Some("image/png"),
        b"data",
    )
    .unwrap();
    assert_eq!(report.filename, "evilname.png");
    assert_eq!(report.path, "Assets/evilname.png");
    assert!(dir.path().join("Assets/evilname.png").is_file());

    let windows = save_attachment(
        &store,
        &config,
        Some("C:\\tmp\\..\\.hidden.png"),
        None,
        b"d",
    )
    .unwrap();
    assert_eq!(windows.filename, "hidden.png");
    let dots = save_attachment(&store, &config, Some("..."), Some("image/gif"), b"g").unwrap();
    assert!(dots.filename.starts_with("paste-"), "{}", dots.filename);
    assert!(dots.filename.ends_with(".gif"), "{}", dots.filename);
}

#[test]
fn list_reports_references_orphans_and_resolves_encoded_paths() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "Assets/photo.png", "png");
    write_file(root, "Assets/my photo.png", "space");
    write_file(root, "Assets/orphan.png", "orphan");
    write_file(
        root,
        "notes/a.md",
        "# A\n\n![[../Assets/photo.png]]\n\n![ext](https://example.com/x.png)\n",
    );
    write_file(
        root,
        "index.md",
        "# Index\n\n![spaced](Assets/my%20photo.png)\n",
    );
    let (store, index) = open_vault(root);
    let config = VaultConfig::default();

    let items = list_attachments(&store, &index, &config).unwrap();
    let paths: Vec<&str> = items.iter().map(|item| item.path.as_str()).collect();
    assert_eq!(
        paths,
        vec![
            "Assets/my photo.png",
            "Assets/orphan.png",
            "Assets/photo.png"
        ]
    );
    let spaced = &items[0];
    assert_eq!(spaced.referenced_by, vec![note_id("index.md")]);
    assert!(!spaced.is_orphan);
    assert_eq!(spaced.size, 5);
    let orphan = &items[1];
    assert!(orphan.referenced_by.is_empty());
    assert!(orphan.is_orphan);
    let photo = &items[2];
    assert_eq!(photo.referenced_by, vec![note_id("notes/a.md")]);
    assert!(!photo.is_orphan);

    let orphans = list_orphan_attachments(&store, &index, &config).unwrap();
    assert_eq!(orphans.len(), 1);
    assert_eq!(orphans[0].path, "Assets/orphan.png");

    // Missing attachments directory yields an empty list.
    let empty_dir = TempDir::new().unwrap();
    let (empty_store, empty_index) = open_vault(empty_dir.path());
    assert!(
        list_attachments(&empty_store, &empty_index, &config)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn read_asset_bytes_blocks_traversal_hidden_paths_and_symlink_escapes() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "Assets/photo.png", "hello");
    write_file(root, ".mica/secret.txt", "hidden");
    write_file(root, "notes/n.md", "# N\n");

    let outside = TempDir::new().unwrap();
    let outside_file = outside.path().join("outside.txt");
    fs::write(&outside_file, "outside").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside_file, root.join("Assets/escape.txt")).unwrap();

    let config = VaultConfig::default();
    let store = VaultStore::new(root, &config).unwrap();

    assert_eq!(
        read_asset_bytes(&store, &config, "Assets/photo.png").unwrap(),
        b"hello"
    );

    let traversal = read_asset_bytes(&store, &config, "../outside.txt").unwrap_err();
    assert!(
        matches!(traversal, MicaError::InvalidOperation(_)),
        "{traversal}"
    );
    let nested = read_asset_bytes(&store, &config, "Assets/../../outside.txt").unwrap_err();
    assert!(matches!(nested, MicaError::InvalidOperation(_)), "{nested}");
    let absolute = read_asset_bytes(&store, &config, "/etc/passwd").unwrap_err();
    assert!(
        matches!(absolute, MicaError::InvalidOperation(_)),
        "{absolute}"
    );
    let hidden = read_asset_bytes(&store, &config, ".mica/secret.txt").unwrap_err();
    assert!(matches!(hidden, MicaError::InvalidOperation(_)), "{hidden}");
    let missing = read_asset_bytes(&store, &config, "Assets/missing.png").unwrap_err();
    assert!(
        matches!(&missing, MicaError::AttachmentNotFound(path) if path == "Assets/missing.png"),
        "{missing}"
    );
    let outside_dir = read_asset_bytes(&store, &config, "notes/n.md").unwrap_err();
    assert!(
        matches!(outside_dir, MicaError::InvalidOperation(_)),
        "{outside_dir}"
    );
    #[cfg(unix)]
    {
        let escape = read_asset_bytes(&store, &config, "Assets/escape.txt").unwrap_err();
        assert!(matches!(escape, MicaError::PathOutsideVault(_)), "{escape}");
    }
}

#[test]
fn delete_protects_referenced_attachments_unless_forced() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "Assets/used.png", "used");
    write_file(root, "Assets/orphan.png", "orphan");
    write_file(root, "Assets/nested/used.png", "nested");
    write_file(root, "note.md", "# Note\n\n![[Assets/used.png]]\n");
    write_file(root, "other/file.png", "other");
    let (store, index) = open_vault(root);
    let config = VaultConfig::default();

    let orphan = delete_attachment(&store, &index, &config, "Assets/orphan.png", false).unwrap();
    assert_eq!(orphan.path, "Assets/orphan.png");
    assert!(orphan.deleted);
    assert!(!root.join("Assets/orphan.png").exists());

    let blocked = delete_attachment(&store, &index, &config, "Assets/used.png", false).unwrap_err();
    match blocked {
        MicaError::AttachmentInUse {
            path,
            referenced_by,
        } => {
            assert_eq!(path, "Assets/used.png");
            assert_eq!(referenced_by, vec![note_id("note.md")]);
        }
        other => panic!("expected AttachmentInUse, got {other}"),
    }
    assert!(root.join("Assets/used.png").is_file());

    let forced = delete_attachment(&store, &index, &config, "Assets/used.png", true).unwrap();
    assert!(forced.deleted);
    assert!(!root.join("Assets/used.png").exists());

    let outside = delete_attachment(&store, &index, &config, "other/file.png", false).unwrap_err();
    assert!(
        matches!(outside, MicaError::InvalidOperation(_)),
        "{outside}"
    );
    assert!(root.join("other/file.png").is_file());
    let note = delete_attachment(&store, &index, &config, "note.md", true).unwrap_err();
    assert!(matches!(note, MicaError::InvalidOperation(_)), "{note}");
    let traversal =
        delete_attachment(&store, &index, &config, "Assets/../other/file.png", false).unwrap_err();
    assert!(
        matches!(traversal, MicaError::InvalidOperation(_)),
        "{traversal}"
    );
    let missing =
        delete_attachment(&store, &index, &config, "Assets/missing.png", false).unwrap_err();
    assert!(
        matches!(missing, MicaError::AttachmentNotFound(_)),
        "{missing}"
    );
}

#[cfg(unix)]
#[test]
fn save_rejects_symlinked_attachments_dir_without_creating_outside() {
    use std::os::unix::fs::symlink;

    let dir = TempDir::new().unwrap();
    let outside = TempDir::new().unwrap();
    symlink(outside.path(), dir.path().join("linked")).unwrap();
    let config = VaultConfig {
        attachments: mica_core::AttachmentsConfig {
            directory: "linked/assets".to_owned(),
            paste_image: true,
        },
        ..VaultConfig::default()
    };
    let store = VaultStore::new(dir.path(), &config).unwrap();
    let err = save_attachment(&store, &config, Some("x.png"), Some("image/png"), b"x").unwrap_err();
    assert!(matches!(err, MicaError::PathOutsideVault(_)), "{err}");
    assert!(!outside.path().join("Assets").exists());
}

fn open_vault_with_config(root: &Path, config: &VaultConfig) -> (VaultStore, VaultIndex) {
    let store = VaultStore::new(root, config).unwrap();
    let (index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    (store, index)
}

#[test]
fn cleanup_preserves_asset_referenced_only_by_template() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "Assets/template-only.png", "png");
    write_file(root, "Assets/orphan.png", "orphan");
    write_file(
        root,
        ".mica/templates/card.md",
        "# Card\n\n![[Assets/template-only.png]]\n",
    );
    let (store, index) = open_vault(root);
    let config = VaultConfig::default();

    let report = cleanup_orphan_attachments(&store, &index, &config).unwrap();
    assert_eq!(report.removed, vec!["Assets/orphan.png".to_owned()]);
    assert!(root.join("Assets/template-only.png").is_file());
    assert!(!root.join("Assets/orphan.png").exists());
}

#[test]
fn cleanup_preserves_asset_referenced_only_by_ignored_note() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    let config = VaultConfig {
        ignore: vec!["ignored".to_owned()],
        ..VaultConfig::default()
    };
    write_file(root, "Assets/ignored-only.png", "png");
    write_file(root, "Assets/orphan.png", "orphan");
    write_file(
        root,
        "ignored/draft.md",
        "# Draft\n\n![pic](Assets/ignored-only.png)\n",
    );
    let (store, index) = open_vault_with_config(root, &config);

    let report = cleanup_orphan_attachments(&store, &index, &config).unwrap();
    assert_eq!(report.removed, vec!["Assets/orphan.png".to_owned()]);
    assert!(root.join("Assets/ignored-only.png").is_file());
    assert!(!root.join("Assets/orphan.png").exists());
}

#[test]
fn cleanup_preserves_asset_referenced_only_by_trashed_note() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "Assets/trashed-only.png", "png");
    write_file(root, "Assets/orphan.png", "orphan");
    write_file(
        root,
        "notes/trashed.md",
        "# Trashed\n\n![[../Assets/trashed-only.png]]\n",
    );
    let (store, mut index) = open_vault(root);
    let config = VaultConfig::default();
    trash_note(&store, &mut index, &note_id("notes/trashed.md")).unwrap();
    assert!(!root.join("notes/trashed.md").exists());

    let report = cleanup_orphan_attachments(&store, &index, &config).unwrap();
    assert_eq!(report.removed, vec!["Assets/orphan.png".to_owned()]);
    assert!(root.join("Assets/trashed-only.png").is_file());
    assert!(!root.join("Assets/orphan.png").exists());
}

#[test]
fn cleanup_preserves_asset_referenced_only_by_hidden_note() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "Assets/hidden-only.png", "png");
    write_file(root, "Assets/orphan.png", "orphan");
    write_file(
        root,
        ".hidden/secret.md",
        "# Secret\n\n![[Assets/hidden-only.png]]\n",
    );
    let (store, index) = open_vault(root);
    let config = VaultConfig::default();

    let report = cleanup_orphan_attachments(&store, &index, &config).unwrap();
    assert_eq!(report.removed, vec!["Assets/orphan.png".to_owned()]);
    assert!(root.join("Assets/hidden-only.png").is_file());
    assert!(!root.join("Assets/orphan.png").exists());
}

#[test]
fn cleanup_preserves_template_and_ignored_cover_and_icon_assets() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    let config = VaultConfig {
        ignore: vec!["ignored".to_owned()],
        ..VaultConfig::default()
    };
    write_file(root, "Assets/template-cover.png", "cover");
    write_file(root, "Assets/template-icon.png", "icon");
    write_file(root, "Assets/ignored-cover.png", "cover");
    write_file(root, "Assets/ignored-icon.png", "icon");
    write_file(root, "Assets/orphan.png", "orphan");
    write_file(
        root,
        ".mica/templates/card.md",
        "---\ncover: Assets/template-cover.png\nicon: Assets/template-icon.png\n---\n# Card\n",
    );
    write_file(
        root,
        "ignored/draft.md",
        "---\ncover: Assets/ignored-cover.png\nicon: Assets/ignored-icon.png\n---\n# Draft\n",
    );
    let (store, index) = open_vault_with_config(root, &config);

    let report = cleanup_orphan_attachments(&store, &index, &config).unwrap();
    assert_eq!(report.removed, vec!["Assets/orphan.png".to_owned()]);
    for kept in [
        "Assets/template-cover.png",
        "Assets/template-icon.png",
        "Assets/ignored-cover.png",
        "Assets/ignored-icon.png",
    ] {
        assert!(root.join(kept).is_file(), "missing {kept}");
    }
    assert!(!root.join("Assets/orphan.png").exists());
}

#[test]
fn cleanup_preserves_markdown_link_reference_in_template() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "Assets/manual.pdf", "pdf");
    write_file(
        root,
        ".mica/templates/card.md",
        "# Card\n\n[manual](Assets/manual.pdf)\n",
    );
    let (store, index) = open_vault(root);
    let config = VaultConfig::default();

    let report = cleanup_orphan_attachments(&store, &index, &config).unwrap();
    assert!(report.removed.is_empty(), "{report:?}");
    assert!(root.join("Assets/manual.pdf").is_file());
}

#[test]
fn cleanup_aborts_without_deleting_when_scanned_note_cannot_be_read_or_parsed() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "Assets/orphan.png", "orphan");
    write_file(
        root,
        ".mica/templates/bad.md",
        "---\n- just\n- a list\n---\nBody\n",
    );
    let (store, index) = open_vault(root);
    let config = VaultConfig::default();

    let err = cleanup_orphan_attachments(&store, &index, &config).unwrap_err();
    assert!(matches!(err, MicaError::InvalidOperation(_)), "{err}");
    assert!(root.join("Assets/orphan.png").is_file());

    let dir2 = TempDir::new().unwrap();
    let root2 = dir2.path();
    write_file(root2, "Assets/orphan.png", "orphan");
    fs::create_dir_all(root2.join(".hidden")).unwrap();
    fs::write(root2.join(".hidden/unreadable.md"), [0xff, 0xfe]).unwrap();
    let (store2, index2) = open_vault(root2);
    let err = cleanup_orphan_attachments(&store2, &index2, &config).unwrap_err();
    assert!(matches!(err, MicaError::Io { .. }), "{err}");
    assert!(root2.join("Assets/orphan.png").is_file());
}
