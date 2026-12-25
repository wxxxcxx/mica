//! Integration tests for first-class `cover` and `icon` through vault writes.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;

use mica_core::{
    CreateNoteOptions, FrontmatterPatch, VaultConfig, VaultIndex, VaultStore, create_note,
    get_note, patch_frontmatter,
};
use tempfile::TempDir;

#[test]
fn create_and_patch_cover_and_icon_round_trip_through_index() {
    let dir = TempDir::new().unwrap();
    let config = VaultConfig::default();
    let store = VaultStore::new(dir.path(), &config).unwrap();
    let (mut index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    let options = CreateNoteOptions {
        title: "Covered".to_string(),
        cover: Some("attachments/cover.png".to_string()),
        icon: Some("🚀".to_string()),
        ..CreateNoteOptions::default()
    };
    let summary = create_note(&store, &mut index, &config, &options).unwrap();
    assert_eq!(summary.cover.as_deref(), Some("attachments/cover.png"));
    assert_eq!(summary.icon.as_deref(), Some("🚀"));
    assert!(!summary.extra.contains_key("cover"));
    assert!(!summary.extra.contains_key("icon"));

    let clear = FrontmatterPatch {
        cover: mica_core::PatchField::Delete,
        icon: mica_core::PatchField::Delete,
        ..FrontmatterPatch::default()
    };
    let cleared = patch_frontmatter(&store, &mut index, &config, &summary.id, &clear).unwrap();
    assert_eq!(cleared.cover, None);
    assert_eq!(cleared.icon, None);
    let fetched = get_note(&index, &summary.id).unwrap().unwrap();
    assert_eq!(fetched.cover, None);
    assert_eq!(fetched.icon, None);
    let content = fs::read_to_string(dir.path().join("covered.md")).unwrap();
    assert!(!content.contains("cover:"), "{content}");
    assert!(!content.contains("icon:"), "{content}");
}

#[test]
fn invalid_cover_and_icon_values_are_rejected_on_create_and_patch() {
    let dir = TempDir::new().unwrap();
    let config = VaultConfig::default();
    let store = VaultStore::new(dir.path(), &config).unwrap();
    let (mut index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    for bad_cover in [
        "../../etc/passwd",
        "/abs/cover.png",
        "javascript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "a\\b.png",
        "Assets/../secret.png",
        &"x".repeat(2049),
        "cover\nline",
    ] {
        let options = CreateNoteOptions {
            title: "Bad Cover".to_string(),
            path: Some(mica_core::NoteId::new("bad-cover.md").unwrap()),
            cover: Some(bad_cover.to_string()),
            ..CreateNoteOptions::default()
        };
        assert!(
            matches!(
                create_note(&store, &mut index, &config, &options),
                Err(mica_core::MicaError::InvalidOperation(_))
            ),
            "cover {bad_cover:?} should be rejected"
        );
        assert!(!dir.path().join("bad-cover.md").exists());
    }
    for bad_icon in [
        "javascript:alert(1)",
        "data:text/html,x",
        "icon\nline",
        &"x".repeat(2049),
    ] {
        let options = CreateNoteOptions {
            title: "Bad Icon".to_string(),
            path: Some(mica_core::NoteId::new("bad-icon.md").unwrap()),
            icon: Some(bad_icon.to_string()),
            ..CreateNoteOptions::default()
        };
        assert!(
            matches!(
                create_note(&store, &mut index, &config, &options),
                Err(mica_core::MicaError::InvalidOperation(_))
            ),
            "icon {bad_icon:?} should be rejected"
        );
    }

    let good = create_note(
        &store,
        &mut index,
        &config,
        &CreateNoteOptions {
            title: "Good".to_string(),
            path: Some(mica_core::NoteId::new("good.md").unwrap()),
            cover: Some("https://example.com/cover.png".to_string()),
            icon: Some("🚀".to_string()),
            ..CreateNoteOptions::default()
        },
    )
    .unwrap();
    let before = fs::read_to_string(dir.path().join("good.md")).unwrap();
    let bad_patch = FrontmatterPatch {
        cover: mica_core::PatchField::Set("javascript:alert(1)".to_string()),
        ..FrontmatterPatch::default()
    };
    assert!(matches!(
        patch_frontmatter(&store, &mut index, &config, &good.id, &bad_patch),
        Err(mica_core::MicaError::InvalidOperation(_))
    ));
    assert_eq!(
        fs::read_to_string(dir.path().join("good.md")).unwrap(),
        before
    );
}

#[test]
fn cover_only_attachment_is_not_orphan_protected_and_audited() {
    let dir = TempDir::new().unwrap();
    let config = VaultConfig::default();
    let store = VaultStore::new(dir.path(), &config).unwrap();
    fs::create_dir_all(dir.path().join("Assets")).unwrap();
    fs::write(dir.path().join("Assets/cover.png"), "png").unwrap();
    let (mut index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    let summary = create_note(
        &store,
        &mut index,
        &config,
        &CreateNoteOptions {
            title: "Covered".to_string(),
            path: Some(mica_core::NoteId::new("covered.md").unwrap()),
            cover: Some("Assets/cover.png".to_string()),
            ..CreateNoteOptions::default()
        },
    )
    .unwrap();
    let attachments = mica_core::list_attachments(&store, &index, &config).unwrap();
    let cover = attachments
        .iter()
        .find(|item| item.path == "Assets/cover.png")
        .unwrap();
    assert!(!cover.is_orphan, "{cover:?}");
    assert!(cover.referenced_by.contains(&summary.id));
    assert!(
        mica_core::list_orphan_attachments(&store, &index, &config)
            .unwrap()
            .is_empty()
    );
    assert!(matches!(
        mica_core::delete_attachment(&store, &index, &config, "Assets/cover.png", false),
        Err(mica_core::MicaError::AttachmentInUse { .. })
    ));
    assert!(dir.path().join("Assets/cover.png").is_file());

    let missing = create_note(
        &store,
        &mut index,
        &config,
        &CreateNoteOptions {
            title: "Missing".to_string(),
            path: Some(mica_core::NoteId::new("missing.md").unwrap()),
            cover: Some("Assets/missing.png".to_string()),
            ..CreateNoteOptions::default()
        },
    )
    .unwrap();
    let report = mica_core::audit_vault(&index, &store).unwrap();
    assert!(
        report
            .missing_assets
            .iter()
            .any(|asset| asset.source_id == missing.id && asset.target == "Assets/missing.png"),
        "{:?}",
        report.missing_assets
    );
}

#[test]
fn rename_and_folder_move_rewrite_relative_cover_paths() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    fs::create_dir_all(root.join("Assets")).unwrap();
    fs::write(root.join("Assets/cover.png"), "png").unwrap();
    fs::write(
        root.join("a.md"),
        "---\ntitle: A\ncover: Assets/cover.png\n---\n# A\n",
    )
    .unwrap();
    let config = VaultConfig::default();
    let store = VaultStore::new(root, &config).unwrap();
    let (mut index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    mica_core::rename_note(
        &store,
        &mut index,
        &mica_core::NoteId::new("a.md").unwrap(),
        &mica_core::NoteId::new("sub/a.md").unwrap(),
    )
    .unwrap();
    let moved = fs::read_to_string(root.join("sub/a.md")).unwrap();
    assert!(moved.contains("cover: ../Assets/cover.png"), "{moved}");
    assert!(
        mica_core::audit_vault(&index, &store)
            .unwrap()
            .missing_assets
            .is_empty()
    );

    fs::create_dir_all(root.join("notes")).unwrap();
    fs::write(
        root.join("notes/b.md"),
        "---\ntitle: B\ncover: ../Assets/cover.png\n---\n# B\n",
    )
    .unwrap();
    index.sync(&store).unwrap();
    mica_core::move_folder(&store, &mut index, "notes", "archive/deep/notes").unwrap();
    let folder_moved = fs::read_to_string(root.join("archive/deep/notes/b.md")).unwrap();
    assert!(
        folder_moved.contains("cover: ../../../Assets/cover.png"),
        "{folder_moved}"
    );
    assert!(
        mica_core::audit_vault(&index, &store)
            .unwrap()
            .missing_assets
            .is_empty()
    );
}
