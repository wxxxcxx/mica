//! Integration tests for the audit engine and debounced vault watcher.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::mpsc::Receiver;
use std::time::{Duration, Instant};

use mica_core::{
    AuditReport, DiagnosticKind, NoteId, VaultConfig, VaultIndex, VaultStore, VaultWatchEvent,
    VaultWatcher, audit_vault,
};
use tempfile::TempDir;

fn write_file(root: &Path, rel: &str, content: &str) -> PathBuf {
    let path = root.join(rel);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(&path, content).unwrap();
    path
}

fn open_store(root: &Path) -> VaultStore {
    VaultStore::new(root, &VaultConfig::default()).unwrap()
}

fn note_id(raw: &str) -> NoteId {
    NoteId::new(raw).unwrap()
}

fn synced_report(root: &Path) -> AuditReport {
    let store = open_store(root);
    let (index, _) = VaultIndex::build(&store, VaultConfig::default().search.tokenizer).unwrap();
    audit_vault(&index, &store).unwrap()
}

#[test]
fn audit_reports_broken_and_ambiguous_links() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    let alpha = "# Alpha\n\n[[beta]]\n[[missing-note]]\n[[dup]]\n";
    write_file(root, "alpha.md", alpha);
    write_file(root, "beta.md", "# Beta\n");
    write_file(root, "x/dup.md", "# Dup X\n");
    write_file(root, "y/dup.md", "# Dup Y\n");

    let report = synced_report(root);

    assert_eq!(report.broken_links.len(), 1);
    let broken = &report.broken_links[0];
    assert_eq!(broken.source_id, note_id("alpha.md"));
    assert_eq!(broken.raw_target, "missing-note");
    let expected_start = alpha.find("[[missing-note]]").unwrap();
    assert_eq!(broken.span.start, expected_start);
    assert_eq!(broken.span.end, expected_start + "[[missing-note]]".len());

    assert_eq!(report.ambiguous_links.len(), 1);
    let ambiguous = &report.ambiguous_links[0];
    assert_eq!(ambiguous.source_id, note_id("alpha.md"));
    assert_eq!(ambiguous.raw_target, "dup");
    assert_eq!(
        ambiguous.candidates,
        vec![note_id("x/dup.md"), note_id("y/dup.md")]
    );
    assert_eq!(report.summary.broken_link_count, 1);
    assert_eq!(report.summary.ambiguous_link_count, 1);
    assert_eq!(report.summary.total_notes, 4);
}

#[test]
fn audit_distinguishes_orphans_from_isolated_notes_including_self_links() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "alpha.md", "# Alpha\n\n[[beta]]\n");
    write_file(root, "beta.md", "# Beta\n");
    write_file(root, "lonely.md", "# Lonely\n");
    write_file(root, "looper.md", "# Looper\n\n[[looper]]\n");

    let report = synced_report(root);

    // Alpha has no inbound links, so it is an orphan but has an outbound link.
    assert_eq!(
        report.orphan_notes,
        vec![
            note_id("alpha.md"),
            note_id("lonely.md"),
            note_id("looper.md"),
        ]
    );
    // The self-link in looper does not count as inbound or outbound connectivity.
    assert_eq!(
        report.isolated_notes,
        vec![note_id("lonely.md"), note_id("looper.md")]
    );
    assert_eq!(report.summary.orphan_count, 3);
    assert_eq!(report.summary.isolated_count, 2);
}

#[test]
fn audit_reports_missing_local_assets_and_skips_present_and_external_urls() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "Assets/logo.png", "not really a png");
    let alpha = concat!(
        "# Alpha\n\n",
        "![present](Assets/logo.png)\n",
        "![absent](Assets/missing.png)\n",
        "![remote](https://example.com/image.png)\n",
        "![upper remote](HTTP://example.com/upper.png)\n",
        "![mail](mailto:someone@example.com)\n",
        "![data](data:image/png;base64,AAAA)\n",
    );
    write_file(root, "alpha.md", alpha);

    let report = synced_report(root);

    assert_eq!(report.missing_assets.len(), 1);
    let missing = &report.missing_assets[0];
    assert_eq!(missing.source_id, note_id("alpha.md"));
    assert_eq!(missing.target, "Assets/missing.png");
    let raw = "![absent](Assets/missing.png)";
    let expected_start = alpha.find(raw).unwrap();
    assert_eq!(missing.span.start, expected_start);
    assert_eq!(missing.span.end, expected_start + raw.len());
    assert_eq!(report.summary.missing_asset_count, 1);
}

#[test]
fn audit_reports_frontmatter_parse_diagnostics() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    let broken = "---\ntitle: [unclosed\n---\nBody\n";
    write_file(root, "broken-fm.md", broken);
    write_file(root, "fine.md", "# Fine\n");

    let report = synced_report(root);

    assert_eq!(report.parse_diagnostics.len(), 1);
    let entry = &report.parse_diagnostics[0];
    assert_eq!(entry.note_id, note_id("broken-fm.md"));
    assert_eq!(entry.diagnostic.kind, DiagnosticKind::InvalidFrontmatter);
    assert!(!entry.diagnostic.message.is_empty());
    assert!(entry.diagnostic.span.is_some());
    assert_eq!(report.summary.diagnostic_count, 1);
}

fn wait_for(
    rx: &Receiver<VaultWatchEvent>,
    expected: impl Fn(&VaultWatchEvent) -> bool,
    timeout: Duration,
) -> VaultWatchEvent {
    let deadline = Instant::now() + timeout;
    loop {
        let remaining = deadline
            .checked_duration_since(Instant::now())
            .unwrap_or(Duration::ZERO);
        if remaining.is_zero() {
            break;
        }
        match rx.recv_timeout(remaining) {
            Ok(event) if expected(&event) => return event,
            Ok(_) => continue,
            Err(_) => break,
        }
    }
    panic!("timed out waiting for expected watcher event");
}

#[test]
fn watcher_reports_note_creation_modification_and_removal() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    let store = open_store(root);
    let (_watcher, rx) = VaultWatcher::start(store, Duration::from_millis(80)).unwrap();

    let path = write_file(root, "note.md", "# One\n");
    let created = wait_for(
        &rx,
        |event| *event == VaultWatchEvent::NoteChanged(note_id("note.md")),
        Duration::from_secs(4),
    );
    assert_eq!(created, VaultWatchEvent::NoteChanged(note_id("note.md")));

    fs::write(&path, "# Two\n").unwrap();
    let modified = wait_for(
        &rx,
        |event| *event == VaultWatchEvent::NoteChanged(note_id("note.md")),
        Duration::from_secs(4),
    );
    assert_eq!(modified, VaultWatchEvent::NoteChanged(note_id("note.md")));

    fs::remove_file(&path).unwrap();
    let removed = wait_for(
        &rx,
        |event| *event == VaultWatchEvent::NoteRemoved(note_id("note.md")),
        Duration::from_secs(4),
    );
    assert_eq!(removed, VaultWatchEvent::NoteRemoved(note_id("note.md")));
}

#[test]
fn watcher_reports_config_changes() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    let store = open_store(root);
    let (_watcher, rx) = VaultWatcher::start(store, Duration::from_millis(80)).unwrap();

    write_file(root, ".mica.toml", "frontmatter_format = \"yaml\"\n");
    let event = wait_for(
        &rx,
        |event| *event == VaultWatchEvent::ConfigChanged,
        Duration::from_secs(4),
    );
    assert_eq!(event, VaultWatchEvent::ConfigChanged);
}

#[test]
fn watcher_ignores_index_files_non_markdown_and_ignored_paths() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    let config = VaultConfig {
        ignore: vec!["drafts".to_owned()],
        ..VaultConfig::default()
    };
    let store = VaultStore::new(root, &config).unwrap();
    let (_watcher, rx) = VaultWatcher::start(store, Duration::from_millis(80)).unwrap();

    write_file(root, ".mica/cache.db", "derived");
    write_file(root, "notes.txt", "plain text");
    write_file(root, "drafts/secret.md", "# Draft\n");
    write_file(root, "target/generated.md", "# Generated\n");
    write_file(root, ".hidden/hidden.md", "# Hidden\n");

    assert!(rx.recv_timeout(Duration::from_millis(500)).is_err());
}

#[test]
fn watcher_deduplicates_batched_events() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "seed.md", "# Seed\n");
    let store = open_store(root);
    let (_watcher, rx) = VaultWatcher::start(store, Duration::from_millis(200)).unwrap();

    let path = root.join("seed.md");
    fs::write(&path, "# Update one\n").unwrap();
    fs::write(&path, "# Update two\n").unwrap();

    let event = wait_for(
        &rx,
        |event| *event == VaultWatchEvent::NoteChanged(note_id("seed.md")),
        Duration::from_secs(4),
    );
    assert_eq!(event, VaultWatchEvent::NoteChanged(note_id("seed.md")));
}

#[test]
fn watcher_emits_rescan_required_for_large_batches() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    fs::create_dir_all(root.join("bulk")).unwrap();
    let store = open_store(root);
    let (_watcher, rx) = VaultWatcher::start(store, Duration::from_millis(500)).unwrap();

    for index in 0..55 {
        write_file(root, &format!("bulk/n{index:02}.md"), "# Bulk\n");
    }

    let event = wait_for(
        &rx,
        |event| *event == VaultWatchEvent::RescanRequired,
        Duration::from_secs(5),
    );
    assert_eq!(event, VaultWatchEvent::RescanRequired);
}

#[test]
fn non_utf8_note_is_skipped_and_reported_as_file_diagnostic() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "good.md", "# Good\n\nUnique okapi token.\n");
    fs::write(root.join("bad.md"), [0xff_u8, 0xfe, 0xfd]).unwrap();
    let store = open_store(root);
    let (index, report) =
        VaultIndex::build(&store, VaultConfig::default().search.tokenizer).unwrap();
    assert_eq!(report.added, 1);
    assert!(index.get_note(&note_id("good.md")).is_some());
    assert!(index.get_note(&note_id("bad.md")).is_none());
    assert_eq!(index.diagnostics().len(), 1);
    assert_eq!(index.diagnostics()[0].path, "bad.md");
    assert!(!index.diagnostics()[0].message.is_empty());

    let audit = audit_vault(&index, &store).unwrap();
    assert_eq!(audit.file_diagnostics.len(), 1);
    assert_eq!(audit.file_diagnostics[0].path, "bad.md");
    assert_eq!(audit.summary.total_notes, 1);
}
