//! H3 tests: `.mica/` internal paths reject symlinks and never follow them outside the vault.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

#[cfg(unix)]
mod unix {
    use std::fs;
    use std::os::unix::fs::symlink;
    use std::path::Path;

    use mica_core::{
        AUTO_COMMIT_PENDING_FILE, CONFIG_FILE_NAME, CreateNoteOptions, MicaError, NoteId,
        VaultConfig, VaultIndex, VaultStore, apply_config_patch, audit_vault,
        clear_auto_commit_pending, create_note, create_template, empty_trash, get_template,
        list_folder_icons, list_templates, mark_auto_commit_pending_at, pending_auto_commit_since,
        repair_issue, save_note_as_template, set_folder_icon,
    };
    use tempfile::TempDir;

    fn open_vault(root: &Path) -> (VaultStore, VaultIndex) {
        let config = VaultConfig::default();
        let store = VaultStore::new(root, &config).unwrap();
        let (index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
        (store, index)
    }

    fn assert_symlink_rejected(err: &MicaError) {
        assert!(
            err.is_confinement_rejection()
                && matches!(
                    err,
                    MicaError::InternalPathSymlink(_) | MicaError::PathOutsideVault(_)
                ),
            "expected typed symlink/confinement rejection, got: {err}"
        );
        let text = err.to_string();
        assert!(
            text.contains("symlink") || text.contains("escapes vault"),
            "expected symlink/confinement rejection message, got: {text}"
        );
    }

    #[test]
    fn empty_trash_rejects_symlinked_trash_root_and_preserves_outside() {
        let dir = TempDir::new().unwrap();
        let root = dir.path();
        let outside = TempDir::new().unwrap();
        fs::write(outside.path().join("keep.txt"), "outside").unwrap();
        fs::create_dir_all(root.join(".mica")).unwrap();
        symlink(outside.path(), root.join(".mica/trash")).unwrap();
        let (store, _) = open_vault(root);

        let err = empty_trash(&store).unwrap_err();
        assert_symlink_rejected(&err);
        assert_eq!(
            fs::read_to_string(outside.path().join("keep.txt")).unwrap(),
            "outside"
        );
        assert!(
            root.join(".mica/trash")
                .symlink_metadata()
                .unwrap()
                .is_symlink()
        );

        let list_err = mica_core::list_trash(&store).unwrap_err();
        assert_symlink_rejected(&list_err);
    }

    #[test]
    fn empty_trash_rejects_symlinked_mica_root_and_preserves_outside() {
        let dir = TempDir::new().unwrap();
        let root = dir.path();
        let outside = TempDir::new().unwrap();
        fs::write(outside.path().join("keep.txt"), "outside").unwrap();
        fs::create_dir_all(outside.path().join("trash/entry")).unwrap();
        fs::write(outside.path().join("trash/entry/keep.txt"), "outside").unwrap();
        symlink(outside.path(), root.join(".mica")).unwrap();
        let (store, _) = open_vault(root);

        let err = empty_trash(&store).unwrap_err();
        assert_symlink_rejected(&err);
        assert!(outside.path().join("trash/entry/keep.txt").is_file());
        assert_eq!(
            fs::read_to_string(outside.path().join("keep.txt")).unwrap(),
            "outside"
        );
    }

    #[test]
    fn empty_trash_unlinks_symlink_entries_without_touching_targets() {
        let dir = TempDir::new().unwrap();
        let root = dir.path();
        let outside = TempDir::new().unwrap();
        fs::create_dir_all(outside.path().join("dir-target")).unwrap();
        fs::write(outside.path().join("dir-target/victim.txt"), "keep").unwrap();
        fs::write(outside.path().join("file-target.txt"), "keep-file").unwrap();
        fs::create_dir_all(root.join(".mica/trash")).unwrap();
        symlink(
            outside.path().join("dir-target"),
            root.join(".mica/trash/dir-link"),
        )
        .unwrap();
        symlink(
            outside.path().join("file-target.txt"),
            root.join(".mica/trash/file-link"),
        )
        .unwrap();
        fs::create_dir_all(root.join(".mica/trash/real-entry")).unwrap();
        fs::write(root.join(".mica/trash/real-entry/meta.json"), "{}").unwrap();
        let (store, _) = open_vault(root);

        let report = empty_trash(&store).unwrap();
        assert_eq!(report.removed_count, 3);
        assert!(!root.join(".mica/trash/dir-link").exists());
        assert!(!root.join(".mica/trash/file-link").exists());
        assert!(!root.join(".mica/trash/real-entry").exists());
        assert_eq!(
            fs::read_to_string(outside.path().join("dir-target/victim.txt")).unwrap(),
            "keep"
        );
        assert_eq!(
            fs::read_to_string(outside.path().join("file-target.txt")).unwrap(),
            "keep-file"
        );
    }

    #[test]
    fn pending_marker_rejects_symlink_and_leaves_outside_unchanged() {
        let dir = TempDir::new().unwrap();
        let root = dir.path();
        let outside = TempDir::new().unwrap();
        let target = outside.path().join("pending-target.txt");
        fs::write(&target, "outside").unwrap();
        fs::create_dir_all(root.join(".mica")).unwrap();
        symlink(&target, root.join(AUTO_COMMIT_PENDING_FILE)).unwrap();

        let err = mark_auto_commit_pending_at(root, std::time::UNIX_EPOCH).unwrap_err();
        assert_symlink_rejected(&err);
        let read_err = pending_auto_commit_since(root).unwrap_err();
        assert_symlink_rejected(&read_err);
        let clear_err = clear_auto_commit_pending(root).unwrap_err();
        assert_symlink_rejected(&clear_err);
        assert_eq!(fs::read_to_string(&target).unwrap(), "outside");
        assert!(
            root.join(AUTO_COMMIT_PENDING_FILE)
                .symlink_metadata()
                .unwrap()
                .is_symlink()
        );
    }

    #[test]
    fn template_usage_rejects_symlink_and_leaves_outside_unchanged() {
        let dir = TempDir::new().unwrap();
        let root = dir.path();
        let outside = TempDir::new().unwrap();
        let target = outside.path().join("usage.json");
        fs::write(&target, "outside").unwrap();
        fs::create_dir_all(root.join(".mica/templates")).unwrap();
        fs::create_dir_all(root.join(".mica")).unwrap();
        fs::write(root.join(".mica/templates/t.md"), "# T\n").unwrap();
        symlink(&target, root.join(".mica/template_usage.json")).unwrap();
        let config = VaultConfig::default();
        let store = VaultStore::new(root, &config).unwrap();

        let err = list_templates(&store, &config).unwrap_err();
        assert_symlink_rejected(&err);
        assert_eq!(fs::read_to_string(&target).unwrap(), "outside");
    }

    #[test]
    fn corrupted_template_usage_is_tolerated_by_read_and_create_paths() {
        let dir = TempDir::new().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join(".mica/templates")).unwrap();
        fs::create_dir_all(root.join(".mica")).unwrap();
        fs::write(root.join(".mica/templates/t.md"), "# T\n").unwrap();
        fs::write(root.join(".mica/template_usage.json"), "{not valid json").unwrap();
        let config = VaultConfig::default();
        let store = VaultStore::new(root, &config).unwrap();

        let templates = list_templates(&store, &config).unwrap();
        assert_eq!(templates.len(), 1);
        assert_eq!(templates[0].use_count, 0);
        let detail = get_template(&store, &config, "t").unwrap();
        assert_eq!(detail.info.use_count, 0);

        let created = create_template(&store, &config, "fresh", Some("# Fresh\n"), None).unwrap();
        assert_eq!(created.use_count, 0);
        assert!(root.join(".mica/templates/fresh.md").is_file());
        assert_eq!(
            fs::read_to_string(root.join(".mica/template_usage.json")).unwrap(),
            "{not valid json"
        );
    }

    #[test]
    fn template_create_rejects_symlink_usage_before_writing_template() {
        let dir = TempDir::new().unwrap();
        let root = dir.path();
        let outside = TempDir::new().unwrap();
        let target = outside.path().join("usage.json");
        fs::write(&target, "outside").unwrap();
        fs::create_dir_all(root.join(".mica/templates")).unwrap();
        fs::create_dir_all(root.join(".mica")).unwrap();
        symlink(&target, root.join(".mica/template_usage.json")).unwrap();
        fs::write(root.join("source.md"), "# Source\n").unwrap();
        let config = VaultConfig::default();
        let store = VaultStore::new(root, &config).unwrap();

        let err =
            create_template(&store, &config, "blocked", Some("# Blocked\n"), None).unwrap_err();
        assert_symlink_rejected(&err);
        assert!(!root.join(".mica/templates/blocked.md").exists());
        assert_eq!(fs::read_to_string(&target).unwrap(), "outside");

        let from_note = NoteId::new("source.md").unwrap();
        let err =
            save_note_as_template(&store, &config, &from_note, "blocked-from-note").unwrap_err();
        assert_symlink_rejected(&err);
        assert!(!root.join(".mica/templates/blocked-from-note.md").exists());
        assert_eq!(fs::read_to_string(&target).unwrap(), "outside");
    }

    #[test]
    fn health_dismissed_rejects_symlink_and_leaves_outside_unchanged() {
        let dir = TempDir::new().unwrap();
        let root = dir.path();
        let outside = TempDir::new().unwrap();
        let target = outside.path().join("dismissed.toml");
        fs::write(&target, "[dismissed]\n").unwrap();
        fs::write(root.join("lonely.md"), "# Lonely\n").unwrap();
        fs::create_dir_all(root.join(".mica")).unwrap();
        symlink(&target, root.join(".mica/health-dismissed.toml")).unwrap();
        let (store, index) = open_vault(root);

        let err = audit_vault(&index, &store).unwrap_err();
        assert_symlink_rejected(&err);
        assert_eq!(fs::read_to_string(&target).unwrap(), "[dismissed]\n");
    }

    #[test]
    fn folder_icons_legacy_rejects_symlink_and_keeps_outside_file() {
        let dir = TempDir::new().unwrap();
        let root = dir.path();
        let outside = TempDir::new().unwrap();
        let target = outside.path().join("icons.toml");
        fs::write(&target, "[icons]\n\"a\" = \"📦\"\n").unwrap();
        fs::create_dir_all(root.join(".mica")).unwrap();
        fs::write(root.join(CONFIG_FILE_NAME), "timezone = \"UTC\"\n").unwrap();
        fs::create_dir_all(root.join("a")).unwrap();
        fs::create_dir_all(root.join(".mica")).unwrap();
        symlink(&target, root.join(".mica/folder-icons.toml")).unwrap();
        let (store, _) = open_vault(root);

        let err = list_folder_icons(&store).unwrap_err();
        assert_symlink_rejected(&err);
        assert_eq!(
            fs::read_to_string(&target).unwrap(),
            "[icons]\n\"a\" = \"📦\"\n"
        );
        assert!(root.join(".mica/folder-icons.toml").exists());
    }

    #[test]
    fn normal_internal_paths_still_work_without_symlinks() {
        let dir = TempDir::new().unwrap();
        let root = dir.path();
        fs::write(root.join("a.md"), "# A\n").unwrap();
        fs::create_dir_all(root.join(".mica/templates")).unwrap();
        fs::write(root.join(".mica/templates/t.md"), "# T\n").unwrap();
        let config = VaultConfig::default();
        let store = VaultStore::new(root, &config).unwrap();
        let (mut index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();

        let options = CreateNoteOptions {
            title: "Templated".to_owned(),
            template: Some("t.md".to_owned()),
            path: Some(NoteId::new("new.md").unwrap()),
            ..CreateNoteOptions::default()
        };
        create_note(&store, &mut index, &config, &options).unwrap();
        assert!(root.join(".mica/template_usage.json").is_file());

        mark_auto_commit_pending_at(root, std::time::UNIX_EPOCH).unwrap();
        assert!(pending_auto_commit_since(root).unwrap().is_some());
        clear_auto_commit_pending(root).unwrap();

        let _ = set_folder_icon(&store, ".", Some("⭐"));
        let _ = list_folder_icons(&store);

        apply_config_patch(
            root,
            &mica_core::ConfigOverrides::default(),
            |_| None,
            &mica_core::VaultConfigPatch::default(),
        )
        .unwrap();

        let (store, mut index) = open_vault(root);
        let issue = "orphan:new.md:";
        let _ = repair_issue(&store, &mut index, &config, issue, "dismiss");
    }
}
