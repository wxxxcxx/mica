//! Integration tests for inbox capture, grouping and promotion.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use mica_core::{
    INBOX_DIRECTORY, InboxCaptureRequest, InboxPromoteRequest, MicaError, VaultConfig, VaultIndex,
    VaultStore, audit_vault, capture_inbox_note_at, list_inbox_groups_with_config,
    promote_inbox_note,
};
use tempfile::TempDir;

const T_0130: u64 = 1_798_162_200; // 2026-12-25T01:30:00Z
const T_PREV: u64 = 1_798_153_500; // 2026-12-24T23:05:00Z

fn at(secs: u64) -> SystemTime {
    UNIX_EPOCH + Duration::from_secs(secs)
}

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

fn open_vault(root: &Path) -> (VaultConfig, VaultStore, VaultIndex) {
    let config = VaultConfig {
        timezone: "UTC".to_owned(),
        ..VaultConfig::default()
    };
    let store = VaultStore::new(root, &config).unwrap();
    let (index, _) = VaultIndex::build(&store, config.search.tokenizer).unwrap();
    (config, store, index)
}

fn request(text: &str) -> InboxCaptureRequest {
    InboxCaptureRequest {
        text: text.to_string(),
        title: None,
        tags: Vec::new(),
    }
}

#[test]
fn capture_collides_in_same_minute_and_writes_frontmatter() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    let (config, store, mut index) = open_vault(root);

    let first = capture_inbox_note_at(
        &store,
        &mut index,
        &config,
        &request("First thought"),
        at(T_0130),
    )
    .unwrap();
    let second = capture_inbox_note_at(
        &store,
        &mut index,
        &config,
        &request("Second thought"),
        at(T_0130),
    )
    .unwrap();
    let third = capture_inbox_note_at(
        &store,
        &mut index,
        &config,
        &request("## Third thought\n\nMore."),
        at(T_0130),
    )
    .unwrap();

    assert_eq!(first.id, "2026-12-25-0130");
    assert_eq!(first.path.as_str(), "Inbox/2026-12-25-0130.md");
    assert_eq!(first.title, "First thought");
    assert_eq!(first.created, "2026-12-25T01:30:00Z");
    assert_eq!(second.id, "2026-12-25-0130-2");
    assert_eq!(second.path.as_str(), "Inbox/2026-12-25-0130-2.md");
    assert_eq!(third.id, "2026-12-25-0130-3");
    assert_eq!(third.title, "Third thought");

    let content = read_file(root, "Inbox/2026-12-25-0130.md");
    assert!(content.contains("title: First thought"), "{content}");
    assert!(
        content.contains("created: 2026-12-25T01:30:00Z"),
        "{content}"
    );
    assert!(content.contains("First thought"), "{content}");
    assert!(root.join("Inbox/2026-12-25-0130-2.md").is_file());
    assert!(root.join("Inbox/2026-12-25-0130-3.md").is_file());

    let empty = capture_inbox_note_at(&store, &mut index, &config, &request("  \n "), at(T_0130))
        .unwrap_err();
    assert!(matches!(empty, MicaError::InvalidOperation(_)), "{empty}");
}

#[test]
fn capture_uses_explicit_title_and_tags() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    let (config, store, mut index) = open_vault(root);
    let req = InboxCaptureRequest {
        text: "Body line".to_string(),
        title: Some("  Explicit  ".to_string()),
        tags: vec!["rust".to_string(), "idea".to_string()],
    };
    let item = capture_inbox_note_at(&store, &mut index, &config, &req, at(T_PREV)).unwrap();
    assert_eq!(item.id, "2026-12-24-2305");
    assert_eq!(item.title, "Explicit");
    assert_eq!(item.tags, vec!["idea".to_string(), "rust".to_string()]);
    let content = read_file(root, "Inbox/2026-12-24-2305.md");
    assert!(content.contains("title: Explicit"), "{content}");
}

#[test]
fn list_inbox_groups_groups_by_date_descending_and_skips_non_inbox() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(
        root,
        "Inbox/2026-12-25-0130.md",
        "---\ntitle: Morning\ncreated: 2026-12-25T01:30:00Z\ntags: [a]\n---\n\n# Morning\n",
    );
    write_file(
        root,
        "Inbox/2026-12-25-0200.md",
        "---\ntitle: Later\ncreated: 2026-12-25T02:00:00Z\n---\n\n# Later\n",
    );
    write_file(
        root,
        "Inbox/2026-12-24-2305.md",
        "---\ntitle: Previous\ncreated: 2026-12-24T23:05:00Z\n---\n\n# Previous\n",
    );
    write_file(
        root,
        "notes/outside.md",
        "---\ntitle: Outside\ncreated: 2026-12-26T00:00:00Z\n---\n\n# Outside\n",
    );
    let (config, _store, index) = open_vault(root);

    let groups = list_inbox_groups_with_config(&index, &config);
    let dates: Vec<&str> = groups.iter().map(|group| group.date.as_str()).collect();
    assert_eq!(dates, vec!["2026-12-25", "2026-12-24"]);

    let ids: Vec<&str> = groups[0]
        .items
        .iter()
        .map(|item| item.id.as_str())
        .collect();
    assert_eq!(ids, vec!["2026-12-25-0200", "2026-12-25-0130"]);
    assert_eq!(groups[0].items[1].title, "Morning");
    assert_eq!(groups[0].items[1].path.as_str(), "Inbox/2026-12-25-0130.md");
    assert_eq!(groups[0].items[1].tags, vec!["a".to_string()]);
    assert_eq!(groups[1].items[0].id, "2026-12-24-2305");
    assert!(groups.iter().all(|group| {
        group
            .items
            .iter()
            .all(|item| item.path.parent_dir() == INBOX_DIRECTORY)
    }));
}

#[test]
fn promote_moves_to_root_registers_alias_and_rewrites_links() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(
        root,
        "Inbox/2026-12-25-0130.md",
        "---\ntitle: Idea\ncreated: 2026-12-25T01:30:00Z\n---\n\n# Idea\n\nBody.\n",
    );
    write_file(
        root,
        "source.md",
        "# Source\n\nSee [[2026-12-25-0130]] and [md](Inbox/2026-12-25-0130.md).\n",
    );
    let (config, store, mut index) = open_vault(root);

    let report = promote_inbox_note(
        &store,
        &mut index,
        &config,
        "2026-12-25-0130",
        &InboxPromoteRequest::default(),
    )
    .unwrap();

    assert_eq!(report.from.as_str(), "Inbox/2026-12-25-0130.md");
    assert_eq!(report.to.as_str(), "2026-12-25-0130.md");
    assert_eq!(report.registered_alias, "2026-12-25-0130");
    assert!(report.rewritten_links >= 1, "{report:?}");
    assert!(!root.join("Inbox/2026-12-25-0130.md").exists());
    assert!(root.join("2026-12-25-0130.md").is_file());

    let promoted = read_file(root, "2026-12-25-0130.md");
    assert!(promoted.contains("aliases:"), "{promoted}");
    assert!(promoted.contains("2026-12-25-0130"), "{promoted}");
    assert!(promoted.contains("title: Idea"), "{promoted}");

    let source = read_file(root, "source.md");
    assert!(source.contains("[md](2026-12-25-0130.md)"), "{source}");
    assert!(!source.contains("Inbox/2026-12-25-0130.md"), "{source}");
    assert!(source.contains("[[2026-12-25-0130]]"), "{source}");

    let audit = audit_vault(&index, &store).unwrap();
    assert!(audit.broken_links.is_empty(), "{:?}", audit.broken_links);
}

#[test]
fn promote_accepts_id_variants_and_moves_to_subfolder_with_title() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(
        root,
        "Inbox/2026-12-25-0200.md",
        "---\ntitle: Draft\ncreated: 2026-12-25T02:00:00Z\n---\n\n# Draft\n",
    );
    write_file(
        root,
        "Inbox/2026-12-25-0200-2.md",
        "---\ntitle: Second\ncreated: 2026-12-25T02:00:00Z\n---\n\n# Second\n",
    );
    let (config, store, mut index) = open_vault(root);

    let folder_req = InboxPromoteRequest {
        folder: Some("notes/ideas".to_string()),
        title: Some("Renamed".to_string()),
    };
    let report = promote_inbox_note(
        &store,
        &mut index,
        &config,
        "Inbox/2026-12-25-0200.md",
        &folder_req,
    )
    .unwrap();
    assert_eq!(report.to.as_str(), "notes/ideas/2026-12-25-0200.md");
    assert_eq!(report.registered_alias, "2026-12-25-0200");
    let moved = read_file(root, "notes/ideas/2026-12-25-0200.md");
    assert!(moved.contains("title: Renamed"), "{moved}");
    assert!(moved.contains("2026-12-25-0200"), "{moved}");

    let suffix_report = promote_inbox_note(
        &store,
        &mut index,
        &config,
        "2026-12-25-0200-2.md",
        &InboxPromoteRequest::default(),
    )
    .unwrap();
    assert_eq!(suffix_report.to.as_str(), "2026-12-25-0200-2.md");
    assert_eq!(suffix_report.registered_alias, "2026-12-25-0200-2");
}

#[test]
fn promote_rejects_conflicts_inbox_targets_and_unsafe_ids() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(
        root,
        "Inbox/2026-12-25-0300.md",
        "---\ntitle: Conflict\ncreated: 2026-12-25T03:00:00Z\n---\n\n# Conflict\n",
    );
    write_file(root, "2026-12-25-0300.md", "# Already here\n");
    let (config, store, mut index) = open_vault(root);

    let conflict = promote_inbox_note(
        &store,
        &mut index,
        &config,
        "2026-12-25-0300",
        &InboxPromoteRequest::default(),
    )
    .unwrap_err();
    assert!(
        matches!(conflict, MicaError::NoteAlreadyExists(ref id) if id.as_str() == "2026-12-25-0300.md"),
        "{conflict}"
    );

    for folder in ["inbox", "Inbox/sub"] {
        let req = InboxPromoteRequest {
            folder: Some(folder.to_string()),
            title: None,
        };
        let err =
            promote_inbox_note(&store, &mut index, &config, "2026-12-25-0300", &req).unwrap_err();
        assert!(
            matches!(err, MicaError::InvalidOperation(_)),
            "{folder}: {err}"
        );
    }
    for bad_id in ["../escape", "notes/other.md", "Inbox/../x", "", "Inbox/"] {
        let err = promote_inbox_note(
            &store,
            &mut index,
            &config,
            bad_id,
            &InboxPromoteRequest::default(),
        )
        .unwrap_err();
        assert!(
            matches!(err, MicaError::InvalidOperation(_)),
            "id `{bad_id}`: {err}"
        );
    }
    let missing = promote_inbox_note(
        &store,
        &mut index,
        &config,
        "2099-01-01-0000",
        &InboxPromoteRequest::default(),
    )
    .unwrap_err();
    assert!(matches!(missing, MicaError::NoteNotFound(_)), "{missing}");
}
