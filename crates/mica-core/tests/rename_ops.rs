//! Integration tests for high-level write operations and safe rename.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;
use std::path::Path;

use mica_core::{
    CreateNoteOptions, FrontmatterFormat, FrontmatterPatch, LinkKind, MicaError, NamingConfig,
    NoteId, TaskFilter, VaultConfig, VaultIndex, VaultStore, append_note_body, audit_vault,
    backlinks, create_note, get_note, list_tasks, outgoing_links, patch_frontmatter, plan_rename,
    rename_note, toggle_note_task,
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

fn open_vault(root: &Path, config: &VaultConfig) -> (VaultStore, VaultIndex) {
    let store = VaultStore::new(root, config).unwrap();
    let (index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    (store, index)
}

fn default_vault(root: &Path) -> (VaultStore, VaultIndex) {
    open_vault(root, &VaultConfig::default())
}

#[test]
fn create_note_uses_config_template_and_rejects_duplicates() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    let config = VaultConfig {
        naming: NamingConfig {
            template: "{{date}}-{{slug}}".to_string(),
        },
        ..VaultConfig::default()
    };
    let store = VaultStore::new(root, &config).unwrap();
    let (mut index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    let options = CreateNoteOptions {
        title: "My First Note".to_string(),
        folder: Some("notes".to_string()),
        tags: vec!["alpha".to_string()],
        aliases: vec!["first".to_string()],
        date: Some("2026-03-04".to_string()),
        body: Some("Hello body".to_string()),
        ..CreateNoteOptions::default()
    };

    let summary = create_note(&store, &mut index, &config, &options).unwrap();
    let expected = note_id("notes/2026-03-04-my-first-note.md");
    assert_eq!(summary.id, expected);
    assert_eq!(summary.title, "My First Note");
    assert_eq!(summary.tags, vec!["alpha".to_string()]);
    assert_eq!(summary.aliases, vec!["first".to_string()]);
    assert_eq!(summary.created.as_deref(), Some("2026-03-04"));

    let content = read_file(root, "notes/2026-03-04-my-first-note.md");
    assert!(content.contains("title: My First Note"));
    assert!(content.ends_with("# My First Note\n\nHello body\n"));
    assert!(get_note(&index, &expected).unwrap().is_some());

    let duplicate = create_note(&store, &mut index, &config, &options).unwrap_err();
    assert!(matches!(duplicate, MicaError::NoteAlreadyExists(id) if id == expected));
    assert_eq!(
        read_file(root, "notes/2026-03-04-my-first-note.md"),
        content
    );
}

#[test]
fn patch_frontmatter_preserves_yaml_body_and_syncs_index() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    let original = concat!(
        "---\n",
        "title: Old\n",
        "tags: [alpha]\n",
        "aliases: [one]\n",
        "keep: stays\n",
        "---\n",
        "# Body\n",
        "\n",
        "Trailing text   \n",
    );
    write_file(root, "notes/yaml.md", original);
    let (store, mut index) = default_vault(root);
    let id = note_id("notes/yaml.md");
    let patch = FrontmatterPatch {
        title: Some("New Title".to_string()),
        add_tags: vec!["beta".to_string()],
        remove_tags: vec!["alpha".to_string()],
        add_aliases: vec!["two".to_string()],
        ..FrontmatterPatch::default()
    };

    let summary =
        patch_frontmatter(&store, &mut index, &VaultConfig::default(), &id, &patch).unwrap();
    assert_eq!(summary.title, "New Title");
    assert_eq!(summary.frontmatter_format, FrontmatterFormat::Yaml);
    assert_eq!(summary.tags, vec!["beta".to_string()]);
    assert_eq!(summary.aliases, vec!["one".to_string(), "two".to_string()]);

    let updated = read_file(root, "notes/yaml.md");
    assert!(updated.starts_with("---\n"));
    assert!(updated.ends_with("---\n# Body\n\nTrailing text   \n"));
    assert!(updated.contains("keep: stays"));
    let indexed = get_note(&index, &id).unwrap().unwrap();
    assert_eq!(indexed.title, "New Title");
    assert_eq!(indexed.tags, vec!["beta".to_string()]);
}

#[test]
fn patch_frontmatter_preserves_toml_comments_and_syncs_index() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    let original = concat!(
        "+++\n",
        "# keep comment\n",
        "title = \"Old\"\n",
        "tags = [\"alpha\"]\n",
        "+++\n",
        "Body text\n",
    );
    write_file(root, "notes/toml.md", original);
    let (store, mut index) = default_vault(root);
    let id = note_id("notes/toml.md");
    let patch = FrontmatterPatch {
        title: Some("New Toml".to_string()),
        add_tags: vec!["beta".to_string()],
        ..FrontmatterPatch::default()
    };

    let summary =
        patch_frontmatter(&store, &mut index, &VaultConfig::default(), &id, &patch).unwrap();
    assert_eq!(summary.frontmatter_format, FrontmatterFormat::Toml);
    assert_eq!(summary.title, "New Toml");
    assert_eq!(summary.tags, vec!["alpha".to_string(), "beta".to_string()]);

    let updated = read_file(root, "notes/toml.md");
    assert!(updated.starts_with("+++\n# keep comment\ntitle = \"New Toml\"\n"));
    assert!(updated.ends_with("+++\nBody text\n"));
    assert_eq!(
        get_note(&index, &id).unwrap().unwrap().tags,
        vec!["alpha".to_string(), "beta".to_string()]
    );
}

#[test]
fn patch_frontmatter_rejects_malformed_frontmatter_and_missing_notes() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    let broken = "---\ntitle: unclosed\n";
    write_file(root, "notes/broken.md", broken);
    let (store, mut index) = default_vault(root);
    let id = note_id("notes/broken.md");
    let patch = FrontmatterPatch {
        title: Some("Should Not Apply".to_string()),
        ..FrontmatterPatch::default()
    };

    let err =
        patch_frontmatter(&store, &mut index, &VaultConfig::default(), &id, &patch).unwrap_err();
    assert!(matches!(err, MicaError::MalformedFrontmatter { id: ref got, .. } if got == &id));
    assert_eq!(read_file(root, "notes/broken.md"), broken);

    let missing = note_id("notes/missing.md");
    let err = patch_frontmatter(
        &store,
        &mut index,
        &VaultConfig::default(),
        &missing,
        &patch,
    )
    .unwrap_err();
    assert!(matches!(err, MicaError::NoteNotFound(got) if got == missing));
}

#[test]
fn toggle_note_task_updates_file_and_index() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    let original = "# Tasks\n\n- [ ] first\n- [x] second\n- [ ] third\n";
    write_file(root, "tasks.md", original);
    let (store, mut index) = default_vault(root);
    let id = note_id("tasks.md");
    let filter = TaskFilter {
        note_id: Some(id.clone()),
        ..TaskFilter::default()
    };

    assert!(toggle_note_task(&store, &mut index, &id, 0, None).unwrap());
    assert!(read_file(root, "tasks.md").contains("- [x] first\n"));
    let tasks = list_tasks(&index, &filter).unwrap();
    assert_eq!(tasks.len(), 3);
    assert!(tasks[0].checked);
    assert!(tasks[1].checked);
    assert!(!tasks[2].checked);

    assert!(!toggle_note_task(&store, &mut index, &id, 1, Some(false)).unwrap());
    assert!(read_file(root, "tasks.md").contains("- [ ] second\n"));
    let tasks = list_tasks(&index, &filter).unwrap();
    assert!(!tasks[1].checked);

    assert!(toggle_note_task(&store, &mut index, &id, 2, Some(true)).unwrap());
    let content = read_file(root, "tasks.md");
    assert!(content.contains("- [x] third\n"));
    assert!(list_tasks(&index, &filter).unwrap()[2].checked);

    let out_of_range = toggle_note_task(&store, &mut index, &id, 9, None).unwrap_err();
    assert!(matches!(out_of_range, MicaError::InvalidOperation(_)));
    assert_eq!(read_file(root, "tasks.md"), content);

    let missing = note_id("gone.md");
    let err = toggle_note_task(&store, &mut index, &missing, 0, None).unwrap_err();
    assert!(matches!(err, MicaError::NoteNotFound(got) if got == missing));
}

#[test]
fn append_note_body_appends_text_and_syncs_index() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "entry.md", "# Entry\n");
    let (store, mut index) = default_vault(root);
    let id = note_id("entry.md");

    append_note_body(&store, &mut index, &id, "Hello").unwrap();
    assert_eq!(read_file(root, "entry.md"), "# Entry\nHello\n");
    assert_eq!(get_note(&index, &id).unwrap().unwrap().title, "Entry");

    append_note_body(&store, &mut index, &id, "More #fresh").unwrap();
    assert_eq!(read_file(root, "entry.md"), "# Entry\nHello\nMore #fresh\n");
    let summary = get_note(&index, &id).unwrap().unwrap();
    assert_eq!(summary.tags, vec!["fresh".to_string()]);

    let missing = note_id("missing.md");
    let err = append_note_body(&store, &mut index, &missing, "x").unwrap_err();
    assert!(matches!(err, MicaError::NoteNotFound(got) if got == missing));
}

#[test]
fn rename_same_directory_rewrites_wiki_and_markdown_links() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "notes/old.md", "# Old\n");
    write_file(
        root,
        "notes/ref.md",
        concat!(
            "# Ref\n\n",
            "Wiki [[old]] and [[old#Heading]] and [[old|Alias]] and [[old.md]].\n",
            "Markdown [md](old.md) and [h](old.md#heading) and [t](old.md \"title\").\n",
        ),
    );
    write_file(
        root,
        "other/peer.md",
        "# Peer\n\nSee [[old]] and [o](../notes/old.md).\n",
    );
    let (store, mut index) = default_vault(root);
    let from = note_id("notes/old.md");
    let to = note_id("notes/new.md");

    let plan = plan_rename(&index, &store, &from, &to).unwrap();
    assert_eq!(plan.from, from);
    assert_eq!(plan.to, to);
    assert!(plan.ambiguous_blockers.is_empty());
    assert_eq!(plan.link_edits.len(), 9);
    assert!(
        plan.link_edits
            .windows(2)
            .all(|pair| (&pair[0].source_id, pair[0].span.start)
                <= (&pair[1].source_id, pair[1].span.start))
    );
    assert!(
        plan.link_edits
            .iter()
            .all(|edit| edit.old_target != edit.new_target)
    );
    let ref_md = plan
        .link_edits
        .iter()
        .find(|edit| edit.source_id == note_id("notes/ref.md") && edit.kind == LinkKind::Markdown)
        .unwrap();
    assert_eq!(ref_md.old_target, "old.md");
    assert_eq!(ref_md.new_target, "new.md");
    let peer_md = plan
        .link_edits
        .iter()
        .find(|edit| edit.source_id == note_id("other/peer.md") && edit.kind == LinkKind::Markdown)
        .unwrap();
    assert_eq!(peer_md.new_target, "../notes/new.md");

    let report = rename_note(&store, &mut index, &from, &to).unwrap();
    assert_eq!(report.from, from);
    assert_eq!(report.to, to);
    assert_eq!(report.rewritten_links, 9);
    assert_eq!(
        report.updated_notes,
        vec![note_id("notes/ref.md"), note_id("other/peer.md")]
    );
    assert!(!root.join("notes/old.md").exists());
    assert_eq!(read_file(root, "notes/new.md"), "# Old\n");
    assert_eq!(
        read_file(root, "notes/ref.md"),
        concat!(
            "# Ref\n\n",
            "Wiki [[new]] and [[new#Heading]] and [[new|Alias]] and [[new.md]].\n",
            "Markdown [md](new.md) and [h](new.md#heading) and [t](new.md \"title\").\n",
        )
    );
    assert_eq!(
        read_file(root, "other/peer.md"),
        "# Peer\n\nSee [[new]] and [o](../notes/new.md).\n"
    );

    let audit = audit_vault(&index, &store).unwrap();
    assert!(audit.broken_links.is_empty());
    assert!(audit.ambiguous_links.is_empty());
    let links = backlinks(&index, &to).unwrap();
    assert_eq!(links.len(), 9);
    assert!(
        links
            .iter()
            .any(|link| link.source_id == note_id("notes/ref.md"))
    );
    assert!(
        links
            .iter()
            .any(|link| link.source_id == note_id("other/peer.md"))
    );
    assert!(backlinks(&index, &from).unwrap().is_empty());
}

#[test]
fn rename_across_directories_updates_incoming_and_moved_outgoing_links() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(
        root,
        "a.md",
        "# A\n\n[other](other.md) and [deep](sub/deep.md) and [self](a.md).\n",
    );
    write_file(root, "other.md", "# Other\n");
    write_file(root, "ref.md", "# Ref\n\n[a](a.md) and [[a]].\n");
    write_file(root, "sub/deep.md", "# Deep\n");
    let (store, mut index) = default_vault(root);
    let from = note_id("a.md");
    let to = note_id("sub/b.md");

    let plan = plan_rename(&index, &store, &from, &to).unwrap();
    assert_eq!(plan.link_edits.len(), 5);
    let moved_edits: Vec<_> = plan
        .link_edits
        .iter()
        .filter(|edit| edit.source_id == from)
        .collect();
    assert_eq!(moved_edits.len(), 3);
    assert!(
        moved_edits
            .iter()
            .any(|edit| edit.old_target == "other.md" && edit.new_target == "../other.md")
    );
    assert!(
        moved_edits
            .iter()
            .any(|edit| edit.old_target == "sub/deep.md" && edit.new_target == "deep.md")
    );
    assert!(
        moved_edits
            .iter()
            .any(|edit| edit.old_target == "a.md" && edit.new_target == "b.md")
    );

    let report = rename_note(&store, &mut index, &from, &to).unwrap();
    assert_eq!(report.rewritten_links, 5);
    assert_eq!(
        report.updated_notes,
        vec![note_id("ref.md"), note_id("sub/b.md")]
    );
    assert_eq!(
        read_file(root, "sub/b.md"),
        "# A\n\n[other](../other.md) and [deep](deep.md) and [self](b.md).\n"
    );
    assert_eq!(
        read_file(root, "ref.md"),
        "# Ref\n\n[a](sub/b.md) and [[b]].\n"
    );
    assert!(!root.join("a.md").exists());

    let audit = audit_vault(&index, &store).unwrap();
    assert!(audit.broken_links.is_empty());
    assert!(audit.ambiguous_links.is_empty());
    let out_links = outgoing_links(&index, &to).unwrap();
    assert_eq!(out_links.len(), 3);
    assert!(
        out_links
            .iter()
            .all(|link| matches!(&link.resolution, mica_core::LinkResolution::Resolved { .. }))
    );
    assert_eq!(backlinks(&index, &to).unwrap().len(), 3);
}

#[test]
fn rename_stem_collision_upgrades_wiki_links_to_full_path() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "old.md", "# Old\n");
    write_file(root, "x/same.md", "# X Same\n");
    write_file(root, "ref.md", "[[old]] and [[old.md]] and [m](old.md)\n");
    let (store, mut index) = default_vault(root);
    let from = note_id("old.md");
    let to = note_id("deep/same.md");

    let plan = plan_rename(&index, &store, &from, &to).unwrap();
    assert_eq!(plan.link_edits.len(), 3);
    let wiki_short = plan
        .link_edits
        .iter()
        .find(|edit| edit.old_target == "old")
        .unwrap();
    assert_eq!(wiki_short.new_target, "deep/same");
    let wiki_md = plan
        .link_edits
        .iter()
        .find(|edit| edit.old_target == "old.md")
        .unwrap();
    assert_eq!(wiki_md.new_target, "deep/same.md");
    let md_edit = plan
        .link_edits
        .iter()
        .find(|edit| edit.kind == LinkKind::Markdown)
        .unwrap();
    assert_eq!(md_edit.new_target, "deep/same.md");

    rename_note(&store, &mut index, &from, &to).unwrap();
    assert_eq!(
        read_file(root, "ref.md"),
        "[[deep/same]] and [[deep/same.md]] and [m](deep/same.md)\n"
    );
    let audit = audit_vault(&index, &store).unwrap();
    assert!(audit.broken_links.is_empty());
    assert!(audit.ambiguous_links.is_empty());
    assert_eq!(backlinks(&index, &to).unwrap().len(), 3);
}

#[test]
fn rename_refuses_ambiguous_links_without_touching_any_file() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    let from_content = "---\ntitle: Shared\n---\n# From\n\n[other](other.md)\n";
    let other_content = "---\ntitle: Shared\n---\n# Other\n";
    let ref_content = "[[Shared]] and [f](from.md)\n";
    write_file(root, "from.md", from_content);
    write_file(root, "other.md", other_content);
    write_file(root, "ref.md", ref_content);
    let (store, mut index) = default_vault(root);
    let from = note_id("from.md");
    let to = note_id("to.md");

    let plan = plan_rename(&index, &store, &from, &to).unwrap();
    assert_eq!(plan.ambiguous_blockers.len(), 1);
    assert_eq!(plan.ambiguous_blockers[0].source_id, note_id("ref.md"));
    assert!(plan.ambiguous_blockers[0].candidates.contains(&from));
    assert_eq!(plan.link_edits.len(), 1);

    let err = rename_note(&store, &mut index, &from, &to).unwrap_err();
    match err {
        MicaError::AmbiguousRename {
            from: got,
            blockers,
        } => {
            assert_eq!(got, from);
            assert_eq!(blockers, plan.ambiguous_blockers);
        }
        other => panic!("expected AmbiguousRename, got {other:?}"),
    }

    assert_eq!(read_file(root, "from.md"), from_content);
    assert_eq!(read_file(root, "other.md"), other_content);
    assert_eq!(read_file(root, "ref.md"), ref_content);
    assert!(!root.join("to.md").exists());
}

#[test]
fn rename_rejects_missing_source_existing_target_and_same_id() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "existing.md", "# Existing\n");
    write_file(root, "taken.md", "# Taken\n");
    let (store, mut index) = default_vault(root);
    let existing = note_id("existing.md");
    let taken = note_id("taken.md");
    let missing = note_id("missing.md");

    let err = plan_rename(&index, &store, &missing, &note_id("moved.md")).unwrap_err();
    assert!(matches!(err, MicaError::NoteNotFound(id) if id == missing));
    let err = plan_rename(&index, &store, &existing, &taken).unwrap_err();
    assert!(matches!(err, MicaError::NoteAlreadyExists(id) if id == taken));
    let err = plan_rename(&index, &store, &existing, &existing).unwrap_err();
    assert!(matches!(err, MicaError::InvalidOperation(_)));
    let hidden = note_id(".hidden/moved.md");
    let err = plan_rename(&index, &store, &existing, &hidden).unwrap_err();
    assert!(matches!(err, MicaError::InvalidOperation(_)));

    let err = rename_note(&store, &mut index, &missing, &note_id("moved.md")).unwrap_err();
    assert!(matches!(err, MicaError::NoteNotFound(id) if id == missing));
    let err = rename_note(&store, &mut index, &existing, &taken).unwrap_err();
    assert!(matches!(err, MicaError::NoteAlreadyExists(id) if id == taken));
    assert_eq!(read_file(root, "existing.md"), "# Existing\n");
    assert_eq!(read_file(root, "taken.md"), "# Taken\n");
}

#[test]
fn rename_aborts_when_stale_span_points_to_another_link() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "old.md", "# Old\n");
    write_file(root, "ref.md", "[[old]]\n");
    let (store, mut index) = default_vault(root);
    let meta = fs::metadata(root.join("ref.md")).unwrap();
    let original_mtime = meta.modified().unwrap();
    fs::write(root.join("ref.md"), "[[xxx]]\n").unwrap();
    let file = fs::OpenOptions::new()
        .write(true)
        .open(root.join("ref.md"))
        .unwrap();
    file.set_modified(original_mtime).unwrap();
    let sync = index.sync(&store).unwrap();
    assert_eq!(
        sync.updated, 0,
        "mtime+size fast path should keep stale index"
    );

    let err = rename_note(&store, &mut index, &note_id("old.md"), &note_id("new.md")).unwrap_err();
    assert!(matches!(err, MicaError::InvalidOperation(_)), "{err}");
    assert!(err.to_string().contains("stale link span"), "{err}");
    assert_eq!(read_file(root, "ref.md"), "[[xxx]]\n");
    assert!(root.join("old.md").is_file());
    assert!(!root.join("new.md").exists());
}

#[cfg(unix)]
#[test]
fn rename_rolls_back_move_when_reference_write_fails() {
    use std::os::unix::fs::PermissionsExt;

    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "old.md", "# Old\n");
    write_file(root, "refs/ref.md", "[[old]]\n");
    let refs = root.join("refs");
    fs::set_permissions(&refs, fs::Permissions::from_mode(0o555)).unwrap();
    let (store, mut index) = default_vault(root);

    let err = rename_note(&store, &mut index, &note_id("old.md"), &note_id("new.md")).unwrap_err();
    fs::set_permissions(&refs, fs::Permissions::from_mode(0o755)).unwrap();
    assert!(matches!(err, MicaError::Io { .. }), "{err}");
    assert_eq!(read_file(root, "old.md"), "# Old\n");
    assert!(!root.join("new.md").exists());
    assert_eq!(read_file(root, "refs/ref.md"), "[[old]]\n");
    assert_eq!(fs::read_dir(root.join("refs")).unwrap().count(), 1);
    assert!(!root.join("new.md").exists());
}
