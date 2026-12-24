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
        cover: Some(String::new()),
        icon: Some(" ".to_string()),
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
