//! Core coverage for Batch D2: global graph and attachment text search.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;
use std::path::Path;

use mica_core::{
    ConfigOverrides, GraphOptions, GraphScope, LiveVault, NoteFilter, SearchOptions, VaultConfig,
    VaultIndex, VaultStore, VaultWatchEvent, export_graph, resolve_vault_config_from_env,
    search_notes_with_options,
};
use tempfile::TempDir;

fn write_file(root: &Path, rel: &str, content: &[u8]) {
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
fn global_graph_adds_tag_nodes_and_edges_and_supports_truncation() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "alpha.md",
        b"---\ntitle: Alpha\ntags: [rust, project]\n---\n\n# Alpha\n\n[[beta]]\n",
    );
    write_file(
        dir.path(),
        "beta.md",
        b"---\ntitle: Beta\ntags: [rust]\n---\n\n# Beta\n",
    );
    write_file(dir.path(), "gamma.md", b"# Gamma\n");
    let (_, _store, index) = open_vault(dir.path());

    let global = export_graph(
        &index,
        &GraphOptions {
            scope: GraphScope::Global,
            ..GraphOptions::default()
        },
    )
    .unwrap();
    assert!(!global.truncated);
    assert!(
        global
            .nodes
            .iter()
            .any(|node| node.id == "alpha.md" && node.kind == "note")
    );
    let tag = global.nodes.iter().find(|node| node.id == "#rust").unwrap();
    assert_eq!(tag.kind, "tag");
    assert_eq!(tag.title, "#rust");
    assert!(
        global
            .nodes
            .iter()
            .any(|node| node.id == "#project" && node.kind == "tag")
    );
    assert!(global.edges.iter().any(|edge| edge.source == "alpha.md"
        && edge.target == "beta.md"
        && edge.relation == "link"));
    assert!(
        global.edges.iter().any(|edge| edge.source == "alpha.md"
            && edge.target == "#rust"
            && edge.relation == "tag")
    );
    assert!(
        global.edges.iter().any(|edge| edge.source == "beta.md"
            && edge.target == "#rust"
            && edge.relation == "tag")
    );

    // Local default stays note-only for backward compatibility.
    let local = export_graph(
        &index,
        &GraphOptions {
            center: Some(mica_core::NoteId::new("alpha.md").unwrap()),
            depth: Some(1),
            ..GraphOptions::default()
        },
    )
    .unwrap();
    assert!(local.nodes.iter().all(|node| node.kind == "note"));
    assert!(local.nodes.iter().all(|node| !node.id.starts_with('#')));

    let limited = export_graph(
        &index,
        &GraphOptions {
            scope: GraphScope::Global,
            limit: Some(2),
            ..GraphOptions::default()
        },
    )
    .unwrap();
    assert_eq!(limited.nodes.len(), 2);
    assert!(limited.truncated);
    let kept: Vec<&str> = limited.nodes.iter().map(|node| node.id.as_str()).collect();
    assert!(
        limited.edges.iter().all(
            |edge| kept.contains(&edge.source.as_str()) && kept.contains(&edge.target.as_str())
        )
    );
}

#[test]
fn attachment_text_search_respects_switch_size_and_updates_on_rename() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        "note.md",
        b"# Note\n\nMentions ordinary note text.\n",
    );
    write_file(
        dir.path(),
        "Assets/guide.txt",
        b"Unique attachment phrase lobster.\n",
    );
    write_file(
        dir.path(),
        "Assets/nested/data.json",
        b"{\"word\": \"lobster\"}\n",
    );
    write_file(dir.path(), "Assets/ignored.bin", b"\x00\x01lobster\x00");
    write_file(
        dir.path(),
        "Assets/fake.pdf",
        b"%PDF plain lobster without binary markers",
    );
    let big = vec![b'a'; 1024 * 1024 + 1];
    write_file(dir.path(), "Assets/big.txt", &big);
    let (_, store, mut index) = open_vault(dir.path());

    let on = SearchOptions {
        aliases: true,
        tags: true,
        attachments: true,
    };
    let off = SearchOptions {
        aliases: true,
        tags: true,
        attachments: false,
    };
    let hits = search_notes_with_options(
        &index,
        Some(&store),
        "lobster",
        &NoteFilter::default(),
        10,
        on,
    )
    .unwrap();
    let mut paths: Vec<&str> = hits
        .iter()
        .filter(|hit| hit.kind == "attachment")
        .filter_map(|hit| hit.attachment_path.as_deref())
        .collect();
    paths.sort();
    assert_eq!(paths, vec!["Assets/guide.txt", "Assets/nested/data.json"]);
    assert!(hits.iter().any(|hit| {
        hit.kind == "attachment"
            && hit
                .snippet
                .as_deref()
                .unwrap_or_default()
                .contains("lobster")
    }));
    assert!(
        hits.iter()
            .all(|hit| hit.attachment_path.as_deref() != Some("Assets/big.txt"))
    );
    assert!(
        hits.iter()
            .all(|hit| hit.attachment_path.as_deref() != Some("Assets/ignored.bin"))
    );
    assert!(
        hits.iter()
            .all(|hit| hit.attachment_path.as_deref() != Some("Assets/fake.pdf"))
    );

    let disabled = search_notes_with_options(
        &index,
        Some(&store),
        "lobster",
        &NoteFilter::default(),
        10,
        off,
    )
    .unwrap();
    assert!(disabled.iter().all(|hit| hit.kind == "note"));

    // Rename the attachment and sync: old path disappears, new path is searchable.
    fs::rename(
        dir.path().join("Assets/guide.txt"),
        dir.path().join("Assets/renamed.txt"),
    )
    .unwrap();
    index.sync(&store).unwrap();
    let hits = search_notes_with_options(
        &index,
        Some(&store),
        "lobster",
        &NoteFilter::default(),
        10,
        on,
    )
    .unwrap();
    let paths: Vec<&str> = hits
        .iter()
        .filter(|hit| hit.kind == "attachment")
        .filter_map(|hit| hit.attachment_path.as_deref())
        .collect();
    assert!(paths.contains(&"Assets/renamed.txt"), "{paths:?}");
    assert!(!paths.contains(&"Assets/guide.txt"), "{paths:?}");
}

#[test]
fn watcher_event_updates_attachment_index_in_live_vault() {
    let dir = TempDir::new().unwrap();
    write_file(dir.path(), "note.md", b"# Note\n");
    write_file(dir.path(), "Assets/old.txt", b"before-unique-token\n");
    let (vault, _) = LiveVault::open(dir.path()).unwrap();
    vault
        .with_read(|_store, index, _config| {
            assert_eq!(
                index
                    .search_attachments_bm25("before-unique-token", 5)?
                    .len(),
                1
            );
            Ok(())
        })
        .unwrap();
    fs::rename(
        dir.path().join("Assets/old.txt"),
        dir.path().join("Assets/new.txt"),
    )
    .unwrap();
    write_file(dir.path(), "Assets/new.txt", b"after-unique-token\n");
    assert!(
        vault
            .apply_watch_event(VaultWatchEvent::AttachmentChanged(
                "Assets/new.txt".to_owned()
            ))
            .unwrap()
    );
    vault
        .with_read(|_store, index, _config| {
            assert!(
                index
                    .search_attachments_bm25("before-unique-token", 5)?
                    .is_empty()
            );
            let hits = index.search_attachments_bm25("after-unique-token", 5)?;
            assert_eq!(hits.len(), 1);
            assert_eq!(hits[0].0, "Assets/new.txt");
            Ok(())
        })
        .unwrap();
}

#[test]
fn search_attachments_config_resolves_and_persists() {
    let dir = TempDir::new().unwrap();
    let (_, resolved) =
        resolve_vault_config_from_env(dir.path(), &ConfigOverrides::default()).unwrap();
    assert!(!resolved.search.attachments.value);
    let patch: mica_core::VaultConfigPatch =
        serde_json::from_str(r#"{"search":{"attachments":true}}"#).unwrap();
    let (_, resolved) =
        mica_core::apply_config_patch(dir.path(), &ConfigOverrides::default(), |_| None, &patch)
            .unwrap();
    assert!(resolved.search.attachments.value);
    assert!(
        fs::read_to_string(dir.path().join(".mica/config.toml"))
            .unwrap()
            .contains("attachments = true")
    );
    let (_, env_resolved) =
        resolve_vault_config_from_env(dir.path(), &ConfigOverrides::default()).unwrap();
    assert!(env_resolved.search.attachments.value);
}
