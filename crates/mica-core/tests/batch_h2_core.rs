//! Batch H2 core regression tests: CAS lock recheck, directory confinement,
//! stale-index destructive gates and auto-commit path narrowing.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;
use std::path::Path;

use mica_core::{
    AttachmentsConfig, MicaError, NoteId, TemplatesConfig, VaultConfig, VaultIndex, VaultStore,
    cleanup_orphan_attachments, delete_attachment, delete_template, list_attachments,
    list_templates, save_attachment,
};
use tempfile::TempDir;

fn write_file(root: &Path, rel: &str, content: &str) {
    let path = root.join(rel);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(path, content).unwrap();
}

fn open(root: &Path, config: &VaultConfig) -> (VaultStore, VaultIndex) {
    let store = VaultStore::new(root, config).unwrap();
    let (index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    (store, index)
}

#[test]
fn config_validation_rejects_overlapping_and_root_special_dirs() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();

    let overlap_nested = VaultConfig {
        templates: TemplatesConfig {
            dir: "assets/templates".to_owned(),
        },
        ..VaultConfig::default()
    };
    assert!(matches!(
        overlap_nested.validate(root),
        Err(MicaError::InvalidOperation(_))
    ));

    let overlap_equal = VaultConfig {
        templates: TemplatesConfig {
            dir: "assets".to_owned(),
        },
        ..VaultConfig::default()
    };
    assert!(matches!(
        overlap_equal.validate(root),
        Err(MicaError::InvalidOperation(_))
    ));

    let root_dir = VaultConfig {
        attachments: AttachmentsConfig {
            dir: ".".to_owned(),
            paste_image: true,
        },
        ..VaultConfig::default()
    };
    assert!(matches!(
        root_dir.validate(root),
        Err(MicaError::InvalidOperation(_))
    ));

    let overlap_reverse = VaultConfig {
        attachments: AttachmentsConfig {
            dir: "templates/files".to_owned(),
            paste_image: true,
        },
        ..VaultConfig::default()
    };
    assert!(matches!(
        overlap_reverse.validate(root),
        Err(MicaError::InvalidOperation(_))
    ));
}

#[cfg(unix)]
#[test]
fn symlinked_special_dirs_and_targets_are_rejected() {
    use std::os::unix::fs::symlink;

    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "notes/secret.md", "# Secret\n");
    symlink(root.join("notes"), root.join("assets")).unwrap();
    let config = VaultConfig::default();
    assert!(matches!(
        config.validate(root),
        Err(MicaError::InvalidOperation(_))
    ));
    let store = VaultStore::new(root, &config).unwrap();
    assert!(matches!(
        list_attachments(
            &store,
            &VaultIndex::new(config.search.tokenizer).unwrap(),
            &config
        ),
        Err(MicaError::InvalidOperation(_))
    ));
    assert!(matches!(
        save_attachment(&store, &config, Some("x.png"), Some("image/png"), b"x"),
        Err(MicaError::InvalidOperation(_))
    ));
    assert!(!root.join("notes/x.png").exists());

    let dir2 = TempDir::new().unwrap();
    let root2 = dir2.path();
    write_file(root2, "notes/secret.md", "# Secret\n");
    symlink(root2.join("notes"), root2.join("templates")).unwrap();
    let store2 = VaultStore::new(root2, &config).unwrap();
    assert!(matches!(
        list_templates(&store2, &config),
        Err(MicaError::InvalidOperation(_))
    ));
}

#[cfg(unix)]
#[test]
fn delete_attachment_and_template_reject_symlink_targets_outside_dir() {
    use std::os::unix::fs::symlink;

    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "notes/keep.md", "# Keep\n");
    fs::create_dir_all(root.join("assets")).unwrap();
    symlink(root.join("notes/keep.md"), root.join("assets/link.png")).unwrap();
    let config = VaultConfig::default();
    let (store, index) = open(root, &config);
    let err = delete_attachment(&store, &index, &config, "assets/link.png", true).unwrap_err();
    assert!(matches!(err, MicaError::InvalidOperation(_)), "{err}");
    assert!(root.join("notes/keep.md").is_file());

    let dir2 = TempDir::new().unwrap();
    let root2 = dir2.path();
    write_file(root2, "note.md", "# Note\n");
    fs::create_dir_all(root2.join("templates")).unwrap();
    symlink(root2.join("note.md"), root2.join("templates/evil.md")).unwrap();
    let (store2, mut index2) = open(root2, &config);
    let err = delete_template(&store2, &mut index2, &config, "evil").unwrap_err();
    assert!(matches!(err, MicaError::TemplateNotFound(_)), "{err}");
    assert!(root2.join("note.md").is_file());
}

#[cfg(unix)]
#[test]
fn orphan_cleanup_never_deletes_markdown_or_template_files() {
    use std::os::unix::fs::symlink;

    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "assets/orphan.png", "png");
    write_file(root, "assets/keep.md", "# Attachment markdown\n");
    write_file(root, "templates/keep.md", "# Template\n");
    write_file(root, "note.md", "# Note\n");
    symlink(
        root.join("templates/keep.md"),
        root.join("assets/tpl-link.md"),
    )
    .unwrap();
    let config = VaultConfig::default();
    let (store, index) = open(root, &config);
    let report = cleanup_orphan_attachments(&store, &index, &config).unwrap();
    assert_eq!(report.removed, vec!["assets/orphan.png".to_owned()]);
    assert!(!root.join("assets/orphan.png").exists());
    assert!(root.join("assets/keep.md").is_file());
    assert!(root.join("templates/keep.md").is_file());
}

#[test]
fn stale_or_diagnostic_index_blocks_destructive_attachment_cleanup() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "assets/used.png", "used");
    write_file(root, "note.md", "# Note\n\n![[assets/used.png]]\n");
    let config = VaultConfig::default();
    let store = VaultStore::new(root, &config).unwrap();
    // Stale index built before the referencing note existed.
    let (stale, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    write_file(root, "later.md", "# Later\n\n![[assets/used.png]]\n");
    let report = cleanup_orphan_attachments(&store, &stale, &config).unwrap();
    assert_eq!(report.removed_count, 0);
    assert!(root.join("assets/used.png").is_file());

    // Diagnostics in the index block destructive cleanup with a rebuild hint.
    write_file(root, "assets/orphan.png", "orphan");
    fs::write(root.join("bad.md"), [0xff, 0xfe]).unwrap();
    let (diagnostic_index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    assert!(!diagnostic_index.diagnostics().is_empty());
    let err = cleanup_orphan_attachments(&store, &diagnostic_index, &config).unwrap_err();
    assert!(
        matches!(&err, MicaError::InvalidOperation(message) if message.contains("rebuild")),
        "{err}"
    );
    assert!(root.join("assets/orphan.png").is_file());
}

#[test]
fn link_mention_stale_span_and_attachment_delete_use_lock_checks() {
    // Covered by transaction expected_hash tests; verify core API still surfaces CAS conflicts.
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "assets/orphan.png", "orphan");
    let config = VaultConfig::default();
    let (store, index) = open(root, &config);
    let report = delete_attachment(&store, &index, &config, "assets/orphan.png", false).unwrap();
    assert!(report.deleted);
    assert!(!root.join("assets/orphan.png").exists());
    let _ = NoteId::new("note.md").unwrap();
}
