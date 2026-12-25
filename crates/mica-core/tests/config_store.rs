//! Public-API tests for vault config (`.mica/config.toml`) and the read-only vault store.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;
use std::path::{Path, PathBuf};

use mica_core::{
    CONFIG_FILE_NAME, FrontmatterFormat, MicaError, NamingConfig, NoteId, SearchConfig,
    TokenizerKind, VaultConfig, VaultStore,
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

fn ids(files: &[mica_core::ScannedFile]) -> Vec<String> {
    files
        .iter()
        .map(|file| file.id.as_str().to_owned())
        .collect()
}

#[test]
fn missing_config_loads_defaults() {
    let dir = TempDir::new().unwrap();
    let config = VaultConfig::load(dir.path()).unwrap();
    assert_eq!(config.frontmatter_format, FrontmatterFormat::Yaml);
    assert!(config.ignore.is_empty());
    assert_eq!(config.search.tokenizer, TokenizerKind::CjkBigram);
    assert_eq!(config.naming.template, "{{slug}}");
    assert_eq!(config, VaultConfig::default());
}

#[test]
fn config_round_trips_through_disk() {
    let dir = TempDir::new().unwrap();
    let config = VaultConfig {
        timezone: "UTC".to_owned(),
        locale: "en".to_owned(),
        frontmatter_format: FrontmatterFormat::Toml,
        ignore: vec!["drafts".to_owned(), "private/**".to_owned()],
        search: SearchConfig {
            tokenizer: TokenizerKind::Trigram,
            aliases: true,
            tags: true,
            attachments: false,
        },
        naming: NamingConfig {
            template: "{{date}}-{{slug}}".to_owned(),
        },
        attachments: mica_core::AttachmentsConfig {
            directory: "files/".to_owned(),
            paste_image: true,
        },
        templates: mica_core::TemplatesConfig::default(),
        inbox: mica_core::InboxConfig {
            directory: "Capture".to_owned(),
        },
        history: mica_core::HistoryConfig::default(),
        folders: Default::default(),
        history_auto_push_blocked_reason: None,
    };
    let path = config.save(dir.path()).unwrap();
    assert_eq!(path, dir.path().join(CONFIG_FILE_NAME));

    let raw = fs::read_to_string(&path).unwrap();
    assert!(raw.contains("frontmatter_format = \"toml\""));
    assert!(raw.contains("tokenizer = \"trigram\""));
    assert!(raw.contains("directory = \"Capture\""));
    assert!(!raw.contains("[templates]"));

    let loaded = VaultConfig::load(dir.path()).unwrap();
    assert_eq!(loaded, config);
}

#[test]
fn all_frontmatter_formats_use_lowercase_toml_names() {
    let dir = TempDir::new().unwrap();
    for (format, expected) in [
        (FrontmatterFormat::Yaml, "yaml"),
        (FrontmatterFormat::Toml, "toml"),
        (FrontmatterFormat::Json, "json"),
        (FrontmatterFormat::None, "none"),
    ] {
        let config = VaultConfig {
            frontmatter_format: format,
            ..VaultConfig::default()
        };
        let path = config.save(dir.path()).unwrap();
        let raw = fs::read_to_string(&path).unwrap();
        assert!(raw.contains(&format!("frontmatter_format = \"{expected}\"")));
        assert_eq!(VaultConfig::load(dir.path()).unwrap(), config);
    }
}

#[test]
fn partial_config_fills_missing_fields_with_defaults() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        CONFIG_FILE_NAME,
        "[search]\ntokenizer = \"unicode61\"\n",
    );
    let config = VaultConfig::load(dir.path()).unwrap();
    assert_eq!(config.frontmatter_format, FrontmatterFormat::Yaml);
    assert_eq!(config.search.tokenizer, TokenizerKind::Unicode61);
    assert_eq!(config.naming.template, "{{slug}}");
}

#[test]
fn invalid_toml_returns_config_error() {
    let dir = TempDir::new().unwrap();
    let path = write_file(dir.path(), CONFIG_FILE_NAME, "not = [valid\n");
    let err = VaultConfig::load(dir.path()).unwrap_err();
    match err {
        MicaError::Config { path: got, .. } => assert_eq!(got, path),
        other => panic!("expected Config error, got {other:?}"),
    }
}

#[test]
fn invalid_frontmatter_format_returns_config_error() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        CONFIG_FILE_NAME,
        "frontmatter_format = \"xml\"\n",
    );
    assert!(matches!(
        VaultConfig::load(dir.path()),
        Err(MicaError::Config { .. })
    ));
}

#[test]
fn tokenizer_names_are_stable() {
    assert_eq!(TokenizerKind::CjkBigram.as_str(), "cjk_bigram");
    assert_eq!(TokenizerKind::Trigram.as_str(), "trigram");
    assert_eq!(TokenizerKind::Unicode61.as_str(), "unicode61");
}

#[test]
fn scan_skips_hard_ignored_hidden_and_custom_ignored_paths() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "keep.md", "# Keep\n");
    write_file(root, "nested/also.md", "# Also\n");
    for ignored in [
        ".git/a.md",
        ".mica/b.md",
        "node_modules/c.md",
        "target/d.md",
        ".hidden/e.md",
    ] {
        write_file(root, ignored, "# Ignored\n");
    }
    write_file(root, "drafts/secret.md", "# Draft\n");
    write_file(root, "whatever.draft.md", "# Draft\n");
    write_file(root, "notes.txt", "not markdown");

    let config = VaultConfig {
        ignore: vec!["drafts".to_owned(), "*.draft.md".to_owned()],
        ..VaultConfig::default()
    };
    let store = VaultStore::new(root, &config).unwrap();
    assert_eq!(store.root(), fs::canonicalize(root).unwrap());
    let files = store.scan_markdown().unwrap();
    assert_eq!(ids(&files), vec!["keep.md", "nested/also.md"]);
}

#[test]
fn scan_respects_gitignore_without_git_repo() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, ".gitignore", "ignored.md\n");
    write_file(root, "ignored.md", "# Ignored\n");
    write_file(root, "kept.md", "# Kept\n");

    let store = VaultStore::new(root, &VaultConfig::default()).unwrap();
    let files = store.scan_markdown().unwrap();
    assert_eq!(ids(&files), vec!["kept.md"]);
}

#[test]
fn scan_matches_md_case_insensitively_and_sorts_by_id() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "zeta.md", "z");
    write_file(root, "Alpha.MD", "a");
    write_file(root, "beta.Md", "b");
    write_file(root, "sub/one.md", "one");

    let store = VaultStore::new(root, &VaultConfig::default()).unwrap();
    let files = store.scan_markdown().unwrap();
    assert_eq!(
        ids(&files),
        vec!["Alpha.MD", "beta.Md", "sub/one.md", "zeta.md"]
    );
}

#[test]
fn scan_reports_metadata_timestamps_and_hash() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    let content = "# Hello\n\nbody\n";
    write_file(root, "note.md", content);

    let store = VaultStore::new(root, &VaultConfig::default()).unwrap();
    let files = store.scan_markdown().unwrap();
    assert_eq!(files.len(), 1);
    let file = &files[0];
    assert_eq!(file.size, content.len() as u64);
    assert_eq!(
        file.abs_path,
        fs::canonicalize(root.join("note.md")).unwrap()
    );
    assert!(file.mtime_ns > 0);
    let updated = file.timestamps.updated.as_ref().unwrap();
    assert_eq!(updated.len(), 20);
    assert!(updated.ends_with('Z'));
    assert_eq!(updated.as_bytes()[4], b'-');
    assert_eq!(updated.as_bytes()[10], b'T');

    let (read_content, hash) = store.read_note(&file.id).unwrap();
    assert_eq!(read_content, content);
    assert_eq!(hash, VaultStore::hash_content(content));
    assert_eq!(hash, blake3::hash(content.as_bytes()).to_hex().to_string());
    assert_eq!(hash.len(), 64);
}

#[test]
fn read_note_rejects_missing_file() {
    let dir = TempDir::new().unwrap();
    let store = VaultStore::new(dir.path(), &VaultConfig::default()).unwrap();
    let id = NoteId::new("missing.md").unwrap();
    assert!(matches!(store.read_note(&id), Err(MicaError::Io { .. })));
}

#[test]
fn new_rejects_missing_root() {
    let dir = TempDir::new().unwrap();
    let missing = dir.path().join("does-not-exist");
    assert!(matches!(
        VaultStore::new(&missing, &VaultConfig::default()),
        Err(MicaError::Io { .. })
    ));
}

#[cfg(unix)]
#[test]
fn symlink_escape_is_rejected_everywhere() {
    use std::os::unix::fs::symlink;

    let vault = TempDir::new().unwrap();
    let outside = TempDir::new().unwrap();
    let secret = write_file(outside.path(), "secret.md", "# Secret\n");
    symlink(&secret, vault.path().join("escape.md")).unwrap();
    write_file(vault.path(), "inside.md", "# Inside\n");

    let store = VaultStore::new(vault.path(), &VaultConfig::default()).unwrap();
    let files = store.scan_markdown().unwrap();
    assert_eq!(ids(&files), vec!["inside.md"]);

    let escape_id = NoteId::new("escape.md").unwrap();
    assert!(matches!(
        store.read_note(&escape_id),
        Err(MicaError::PathOutsideVault(_))
    ));
}

#[cfg(unix)]
#[test]
fn symlink_inside_vault_is_scanned() {
    use std::os::unix::fs::symlink;

    let vault = TempDir::new().unwrap();
    write_file(vault.path(), "real/target.md", "# Target\n");
    symlink(
        vault.path().join("real/target.md"),
        vault.path().join("alias.md"),
    )
    .unwrap();

    let store = VaultStore::new(vault.path(), &VaultConfig::default()).unwrap();
    let files = store.scan_markdown().unwrap();
    assert_eq!(ids(&files), vec!["alias.md", "real/target.md"]);
}

#[test]
fn asset_exists_checks_source_dir_then_vault_root() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "notes/post.md", "# Post\n");
    write_file(root, "notes/img/sibling.png", "png");
    write_file(root, "shared/logo.png", "png");

    let store = VaultStore::new(root, &VaultConfig::default()).unwrap();
    let source = NoteId::new("notes/post.md").unwrap();

    assert!(store.asset_exists(&source, "img/sibling.png"));
    assert!(store.asset_exists(&source, "shared/logo.png"));
    assert!(store.asset_exists(&source, "./img/sibling.png"));
    assert!(!store.asset_exists(&source, "img/missing.png"));
    assert!(!store.asset_exists(&source, "shared"));
    assert!(!store.asset_exists(&source, "../outside.png"));
    assert!(!store.asset_exists(&source, "https://example.com/logo.png"));
}

#[test]
fn asset_exists_rejects_paths_escaping_the_vault() {
    let vault = TempDir::new().unwrap();
    let outside = TempDir::new().unwrap();
    write_file(outside.path(), "secret.png", "secret");
    write_file(vault.path(), "notes/post.md", "# Post\n");

    let store = VaultStore::new(vault.path(), &VaultConfig::default()).unwrap();
    let source = NoteId::new("notes/post.md").unwrap();
    assert!(!store.asset_exists(&source, "../../secret.png"));

    let absolute = outside.path().join("secret.png");
    let absolute_str = absolute.to_str().unwrap();
    assert!(!store.asset_exists(&source, absolute_str));
}

#[cfg(unix)]
#[test]
fn asset_exists_rejects_symlink_escape() {
    use std::os::unix::fs::symlink;

    let vault = TempDir::new().unwrap();
    let outside = TempDir::new().unwrap();
    let secret = write_file(outside.path(), "secret.png", "secret");
    write_file(vault.path(), "notes/post.md", "# Post\n");
    symlink(&secret, vault.path().join("notes/leak.png")).unwrap();

    let store = VaultStore::new(vault.path(), &VaultConfig::default()).unwrap();
    let source = NoteId::new("notes/post.md").unwrap();
    assert!(!store.asset_exists(&source, "leak.png"));
}

#[test]
fn config_save_is_atomic_and_leaves_no_temp_files() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    let config = VaultConfig::default();
    let path = config.save(root).unwrap();
    assert_eq!(path, root.join(".mica/config.toml"));
    assert!(
        fs::read_to_string(&path)
            .unwrap()
            .contains("frontmatter_format")
    );
    let names: Vec<String> = fs::read_dir(root)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert!(names.iter().all(|name| name == ".mica"), "{names:?}");
    config.save(root).unwrap();
    assert_eq!(VaultConfig::load(root).unwrap(), config);
}
