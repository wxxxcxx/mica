//! Core coverage for interface-alignment batch B features.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;
use std::path::Path;

use mica_core::{
    AttachmentUploadResponse, ConfigOverrides, CreateNoteOptions, NoteFilter, SearchOptions,
    VaultConfig, VaultConfigPatch, VaultIndex, VaultStore, apply_config_patch,
    cleanup_orphan_attachments, copy_template, create_note, create_template, delete_template,
    list_attachments, list_tags_with_metadata, move_entry, rename_note_title,
    resolve_vault_config_from_env, save_attachment, search_notes_with_options, trash_folder,
    update_template,
};
use tempfile::TempDir;

fn write_file(root: &Path, rel: &str, content: &str) {
    let path = root.join(rel);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(&path, content).unwrap();
}

fn open_vault(root: &Path) -> (VaultConfig, VaultStore, VaultIndex) {
    let config = VaultConfig::load(root).unwrap_or_default();
    let store = VaultStore::new(root, &config).unwrap();
    let (index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    (config, store, index)
}

#[test]
fn config_new_switches_resolve_patch_and_use_env() {
    let dir = TempDir::new().unwrap();
    let config = VaultConfig::default();
    assert!(config.search.aliases);
    assert!(config.search.tags);
    assert!(config.attachments.paste_image);

    let (_, resolved) =
        resolve_vault_config_from_env(dir.path(), &ConfigOverrides::default()).unwrap();
    assert!(resolved.search.aliases.value);
    assert!(resolved.search.tags.value);
    assert!(resolved.attachments.paste_image.value);

    let patch: VaultConfigPatch = serde_json::from_str(
        r#"{"search":{"aliases":false,"tags":false},"attachments":{"paste_image":false}}"#,
    )
    .unwrap();
    let (_, resolved) =
        apply_config_patch(dir.path(), &ConfigOverrides::default(), |_| None, &patch).unwrap();
    assert!(!resolved.search.aliases.value);
    assert!(!resolved.search.tags.value);
    assert!(!resolved.attachments.paste_image.value);
    let saved = VaultConfig::load(dir.path()).unwrap();
    assert!(!saved.search.aliases);
    assert!(!saved.search.tags);
    assert!(!saved.attachments.paste_image);
    let raw = fs::read_to_string(dir.path().join(".mica/config.toml")).unwrap();
    assert!(raw.contains("aliases = false"), "{raw}");
    assert!(raw.contains("tags = false"), "{raw}");
    assert!(raw.contains("paste_image = false"), "{raw}");

    // Environment overrides file values and records the env variable name.
    let env_dir = TempDir::new().unwrap();
    let (_, resolved) = mica_core::resolve_vault_config(
        &env_dir.path().join(".mica/config.toml"),
        &ConfigOverrides::default(),
        |key| match key {
            "MICA_SEARCH_ALIASES" => Some("false".to_owned()),
            "MICA_SEARCH_TAGS" => Some("0".to_owned()),
            "MICA_ATTACHMENTS_PASTE_IMAGE" => Some("false".to_owned()),
            _ => None,
        },
    )
    .unwrap();
    assert!(!resolved.search.aliases.value);
    assert_eq!(
        resolved.search.aliases.env_var.as_deref(),
        Some("MICA_SEARCH_ALIASES")
    );
    assert!(!resolved.search.tags.value);
    assert!(!resolved.attachments.paste_image.value);
}

#[test]
fn search_options_control_alias_and_tag_participation() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "note.md",
        "---\ntitle: Ordinary\naliases: [uniquealias]\ntags: [uniquetag]\n---\n\nPlain body words.\n",
    );
    let (_, store, index) = open_vault(dir.path());
    let filter = NoteFilter::default();
    let on = SearchOptions {
        aliases: true,
        tags: true,
        attachments: false,
    };
    let off = SearchOptions {
        aliases: false,
        tags: false,
        attachments: false,
    };
    let alias_on =
        search_notes_with_options(&index, Some(&store), "uniquealias", &filter, 10, on).unwrap();
    assert_eq!(alias_on.len(), 1);
    let alias_off =
        search_notes_with_options(&index, Some(&store), "uniquealias", &filter, 10, off).unwrap();
    assert!(alias_off.is_empty(), "{alias_off:?}");
    let tag_on =
        search_notes_with_options(&index, Some(&store), "uniquetag", &filter, 10, on).unwrap();
    assert_eq!(tag_on.len(), 1);
    let tag_off =
        search_notes_with_options(&index, Some(&store), "uniquetag", &filter, 10, off).unwrap();
    assert!(tag_off.is_empty(), "{tag_off:?}");
}

#[test]
fn attachment_metadata_batch_response_and_orphan_cleanup() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "note.md", "# Note\n\n![[Assets/used.png]]\n");
    let config = VaultConfig::default();
    let store = VaultStore::new(dir.path(), &config).unwrap();
    let used = save_attachment(
        &store,
        &config,
        Some("used.png"),
        Some("image/png"),
        b"used",
    )
    .unwrap();
    let orphan = save_attachment(
        &store,
        &config,
        Some("orphan.pdf"),
        Some("application/pdf"),
        b"pdf",
    )
    .unwrap();
    let (mut index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();

    let items = list_attachments(&store, &index, &config).unwrap();
    let used_item = items.iter().find(|item| item.path == used.path).unwrap();
    assert_eq!(used_item.kind, "image");
    assert!(used_item.modified.is_some());
    let orphan_item = items.iter().find(|item| item.path == orphan.path).unwrap();
    assert_eq!(orphan_item.kind, "document");
    assert!(orphan_item.is_orphan);

    let response =
        AttachmentUploadResponse::from_reports(vec![used.clone(), orphan.clone()]).unwrap();
    assert_eq!(response.first.path, used.path);
    assert_eq!(response.files.as_ref().unwrap().len(), 2);
    let single = AttachmentUploadResponse::from_reports(vec![used.clone()]).unwrap();
    assert!(single.files.is_none());

    let report = cleanup_orphan_attachments(&store, &index, &config).unwrap();
    assert_eq!(report.removed, vec![orphan.path.clone()]);
    assert_eq!(report.removed_count, 1);
    assert_eq!(report.freed_bytes, 3);
    assert!(!dir.path().join(&orphan.path).exists());
    assert!(dir.path().join(&used.path).is_file());
    let _ = &mut index;
}

#[test]
fn paste_image_false_rejects_unnamed_paste_but_allows_named_uploads() {
    let dir = TempDir::new().unwrap();
    let config = VaultConfig {
        attachments: mica_core::AttachmentsConfig {
            directory: "Assets/".to_owned(),
            paste_image: false,
        },
        ..VaultConfig::default()
    };
    let store = VaultStore::new(dir.path(), &config).unwrap();
    let err = save_attachment(&store, &config, None, Some("image/png"), b"png").unwrap_err();
    assert!(err.to_string().contains("paste_image"), "{err}");
    let named =
        save_attachment(&store, &config, Some("shot.png"), Some("image/png"), b"png").unwrap();
    assert_eq!(named.path, "Assets/shot.png");
}

#[test]
fn tag_metadata_reports_last_used_and_family_totals() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "a.md",
        "---\ntitle: A\ntags: [project]\nupdated: 2024-01-01T00:00:00Z\n---\n\n# A\n",
    );
    write_file(
        dir.path(),
        "b.md",
        "---\ntitle: B\ntags: [project/sub]\nupdated: 2025-05-05T00:00:00Z\n---\n\n# B\n",
    );
    let (_, _, index) = open_vault(dir.path());
    let tags = list_tags_with_metadata(&index).unwrap();
    let parent = tags.iter().find(|tag| tag.tag == "project").unwrap();
    assert_eq!(parent.count, 1);
    assert_eq!(parent.family_total, 2);
    assert!(parent.last_used.is_some());
    let child = tags.iter().find(|tag| tag.tag == "project/sub").unwrap();
    assert_eq!(child.count, 1);
    assert_eq!(child.family_total, 1);
}

#[test]
fn rename_title_keeps_path_while_move_collision_adds_suffix() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "Inbox/todo.md",
        "---\ntitle: Old\n---\n\n# Old\n",
    );
    write_file(dir.path(), "archive/todo.md", "# Existing\n");
    let (config, store, mut index) = open_vault(dir.path());
    let id = mica_core::NoteId::new("Inbox/todo.md").unwrap();

    let summary = rename_note_title(&store, &mut index, &config, &id, "New Title").unwrap();
    assert_eq!(summary.title, "New Title");
    assert_eq!(summary.id.as_str(), "Inbox/todo.md");
    assert!(dir.path().join("Inbox/todo.md").is_file());

    let report = move_entry(&store, &mut index, "Inbox/todo.md", "archive").unwrap();
    assert_eq!(report.to, "archive/todo-2.md");
    assert!(dir.path().join("archive/todo-2.md").is_file());
    assert!(dir.path().join("archive/todo.md").is_file());
    assert!(!dir.path().join("Inbox/todo.md").exists());
}

#[test]
fn folder_delete_moves_entire_folder_to_trash() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "docs/a.md", "# A\n");
    write_file(dir.path(), "docs/sub/b.md", "# B\n");
    let (_, store, mut index) = open_vault(dir.path());
    let report = trash_folder(&store, &mut index, "docs").unwrap();
    assert_eq!(report.entry.original_path, "docs");
    assert!(matches!(
        report.entry.kind,
        mica_core::TrashItemKind::Folder
    ));
    assert!(!dir.path().join("docs").exists());
    assert!(
        index
            .notes()
            .keys()
            .all(|id| !id.as_str().starts_with("docs/"))
    );
}

#[test]
fn template_crud_description_and_usage_count() {
    let dir = TempDir::new().unwrap();
    let config = VaultConfig::default();
    let store = VaultStore::new(dir.path(), &config).unwrap();
    let (mut index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();

    let created = create_template(
        &store,
        &config,
        "meeting",
        Some("# {{title}}\n"),
        Some("Team meeting notes"),
    )
    .unwrap();
    assert_eq!(created.description.as_deref(), Some("Team meeting notes"));
    assert_eq!(created.use_count, 0);

    let updated = update_template(
        &store,
        &config,
        "meeting",
        "# Updated {{title}}\n",
        Some("Updated description"),
    )
    .unwrap();
    assert_eq!(
        updated.info.description.as_deref(),
        Some("Updated description")
    );
    assert!(updated.content.contains("Updated {{title}}"));

    let copied = copy_template(&store, &config, "meeting", "meeting-copy").unwrap();
    assert_eq!(copied.name, "meeting-copy");
    assert_eq!(copied.description.as_deref(), Some("Updated description"));

    let options = CreateNoteOptions {
        title: "Weekly".to_owned(),
        template: Some("meeting.md".to_owned()),
        ..CreateNoteOptions::default()
    };
    let note = create_note(&store, &mut index, &config, &options).unwrap();
    assert!(note.title.contains("Weekly"));
    let list = mica_core::list_templates(&store, &config).unwrap();
    let meeting = list.iter().find(|item| item.name == "meeting").unwrap();
    assert_eq!(meeting.use_count, 1);
    // Usage is persisted under `.mica/`, never inside the template file.
    let raw = fs::read_to_string(dir.path().join(".mica/templates/meeting.md")).unwrap();
    assert!(!raw.contains("use_count"), "{raw}");
    assert!(dir.path().join(".mica/template_usage.json").is_file());

    let trash = delete_template(&store, &mut index, &config, "meeting-copy").unwrap();
    assert_eq!(trash.entry.original_path, ".mica/templates/meeting-copy.md");
    let list = mica_core::list_templates(&store, &config).unwrap();
    assert!(list.iter().all(|item| item.name != "meeting-copy"));
}
