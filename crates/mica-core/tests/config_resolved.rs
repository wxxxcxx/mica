//! Tests for config precedence, diff writes and live-vault config reloads.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;
use std::path::Path;

use mica_core::config::validate_attachments_directory;
use mica_core::{
    AttachmentsConfig, CONFIG_FILE_NAME, ConfigOverrides, ConfigSource, FrontmatterFormat,
    LiveVault, MicaError, NamingConfigPatch, SearchConfigPatch, TokenizerKind, VaultConfig,
    VaultConfigPatch, apply_config_patch, resolve_vault_config,
};
use tempfile::TempDir;

fn write_file(root: &Path, rel: &str, content: &str) {
    let path = root.join(rel);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(path, content).unwrap();
}

fn env_lookup(pairs: &'static [(&'static str, &'static str)]) -> impl Fn(&str) -> Option<String> {
    move |key| {
        pairs
            .iter()
            .find(|(name, _)| *name == key)
            .map(|(_, value)| (*value).to_owned())
    }
}

fn no_env(_: &str) -> Option<String> {
    None
}

#[test]
fn attachments_directory_defaults_and_round_trips() {
    let dir = TempDir::new().unwrap();
    let config = VaultConfig::load(dir.path()).unwrap();
    assert_eq!(config.attachments.directory, "Assets");
    assert_eq!(config.attachments, AttachmentsConfig::default());

    let custom = VaultConfig {
        attachments: AttachmentsConfig {
            directory: "files/".to_owned(),
            paste_image: true,
        },
        ..VaultConfig::default()
    };
    custom.save(dir.path()).unwrap();
    assert_eq!(VaultConfig::load(dir.path()).unwrap(), custom);
}

#[test]
fn invalid_attachments_directories_are_rejected() {
    for dir in ["", "   ", "/abs/path", "../escape", ".mica/foo", ".git/foo"] {
        let err = validate_attachments_directory(dir).unwrap_err();
        assert!(
            matches!(err, MicaError::InvalidOperation(_)),
            "dir {dir:?} -> {err:?}"
        );
    }
    assert!(validate_attachments_directory("Assets/").is_ok());
    assert!(validate_attachments_directory("notes/assets").is_ok());

    let dir = TempDir::new().unwrap();
    let config = VaultConfig {
        attachments: AttachmentsConfig {
            directory: "../escape".to_owned(),
            paste_image: true,
        },
        ..VaultConfig::default()
    };
    assert!(matches!(
        config.validate(dir.path()),
        Err(MicaError::InvalidOperation(_))
    ));
}

#[test]
fn validate_rejects_empty_template_and_bad_ignore_glob() {
    let dir = TempDir::new().unwrap();
    let empty_template = VaultConfig {
        naming: mica_core::NamingConfig {
            template: "  ".to_owned(),
        },
        ..VaultConfig::default()
    };
    assert!(matches!(
        empty_template.validate(dir.path()),
        Err(MicaError::InvalidOperation(_))
    ));

    let bad_glob = VaultConfig {
        ignore: vec!["[unclosed".to_owned()],
        ..VaultConfig::default()
    };
    assert!(matches!(
        bad_glob.validate(dir.path()),
        Err(MicaError::InvalidOperation(_))
    ));
}

#[test]
fn precedence_default_file_env_cli_with_sources() {
    let dir = TempDir::new().unwrap();
    let cli = ConfigOverrides::default();

    let (config, resolved) = resolve_vault_config(dir.path(), &cli, no_env).unwrap();
    assert_eq!(config, VaultConfig::default());
    assert_eq!(resolved.frontmatter_format.source, ConfigSource::Default);
    assert_eq!(resolved.frontmatter_format.value, "yaml");
    assert_eq!(resolved.ignore.source, ConfigSource::Default);
    assert_eq!(resolved.search.tokenizer.source, ConfigSource::Default);
    assert_eq!(resolved.search.tokenizer.value, TokenizerKind::CjkBigram);
    assert_eq!(resolved.naming.template.source, ConfigSource::Default);
    assert_eq!(resolved.naming.template.value, "{{slug}}");
    assert_eq!(resolved.attachments.directory.source, ConfigSource::Default);
    assert_eq!(resolved.attachments.directory.value, "Assets");
    assert!(resolved.attachments.directory.env_var.is_none());

    // Explicit file keys are marked File even when equal to the default.
    write_file(
        dir.path(),
        CONFIG_FILE_NAME,
        concat!(
            "frontmatter_format = \"yaml\"\n",
            "ignore = []\n",
            "[search]\ntokenizer = \"cjk_bigram\"\n",
            "[naming]\ntemplate = \"{{slug}}\"\n",
            "[attachments]\ndir = \"Assets/\"\n",
        ),
    );
    let (_, resolved) = resolve_vault_config(dir.path(), &cli, no_env).unwrap();
    assert_eq!(resolved.frontmatter_format.source, ConfigSource::File);
    assert_eq!(resolved.ignore.source, ConfigSource::File);
    assert_eq!(resolved.search.tokenizer.source, ConfigSource::File);
    assert_eq!(resolved.naming.template.source, ConfigSource::File);
    assert_eq!(resolved.attachments.directory.source, ConfigSource::File);

    write_file(
        dir.path(),
        CONFIG_FILE_NAME,
        concat!(
            "frontmatter_format = \"json\"\n",
            "ignore = [\"drafts\"]\n",
            "[search]\ntokenizer = \"unicode61\"\n",
            "[naming]\ntemplate = \"{{date}}-{{slug}}\"\n",
            "[attachments]\ndir = \"files/\"\n",
        ),
    );
    let env = env_lookup(&[
        ("MICA_FRONTMATTER_FORMAT", " TOML "),
        ("MICA_IGNORE", " a , ,b "),
        ("MICA_SEARCH_TOKENIZER", "TRIGRAM"),
        ("MICA_NAMING_TEMPLATE", " env-{{slug}} "),
        ("MICA_ATTACHMENTS_DIR", "env-assets"),
    ]);
    let (config, resolved) = resolve_vault_config(dir.path(), &cli, env).unwrap();
    assert_eq!(config.frontmatter_format, FrontmatterFormat::Toml);
    assert_eq!(config.ignore, vec!["a".to_owned(), "b".to_owned()]);
    assert_eq!(config.search.tokenizer, TokenizerKind::Trigram);
    assert_eq!(config.naming.template, "env-{{slug}}");
    assert_eq!(config.attachments.directory, "env-assets");
    assert_eq!(resolved.frontmatter_format.source, ConfigSource::Env);
    assert_eq!(
        resolved.frontmatter_format.env_var.as_deref(),
        Some("MICA_FRONTMATTER_FORMAT")
    );
    assert_eq!(resolved.ignore.env_var.as_deref(), Some("MICA_IGNORE"));
    assert_eq!(
        resolved.search.tokenizer.env_var.as_deref(),
        Some("MICA_SEARCH_TOKENIZER")
    );
    assert_eq!(
        resolved.naming.template.env_var.as_deref(),
        Some("MICA_NAMING_TEMPLATE")
    );
    assert_eq!(
        resolved.attachments.directory.env_var.as_deref(),
        Some("MICA_ATTACHMENTS_DIRECTORY")
    );

    let cli = ConfigOverrides {
        frontmatter_format: Some(FrontmatterFormat::None),
        ignore: Some(vec!["cli".to_owned()]),
        search_tokenizer: Some(TokenizerKind::Unicode61),
        naming_template: Some("cli-{{slug}}".to_owned()),
        attachments_directory: Some("cli-assets".to_owned()),
        inbox_directory: None,
    };
    let env = env_lookup(&[
        ("MICA_FRONTMATTER_FORMAT", "toml"),
        ("MICA_IGNORE", "a,b"),
        ("MICA_SEARCH_TOKENIZER", "trigram"),
        ("MICA_NAMING_TEMPLATE", "env"),
        ("MICA_ATTACHMENTS_DIR", "env/"),
    ]);
    let (config, resolved) = resolve_vault_config(dir.path(), &cli, env).unwrap();
    assert_eq!(config.frontmatter_format, FrontmatterFormat::None);
    assert_eq!(config.ignore, vec!["cli".to_owned()]);
    assert_eq!(config.search.tokenizer, TokenizerKind::Unicode61);
    assert_eq!(config.naming.template, "cli-{{slug}}");
    assert_eq!(config.attachments.directory, "cli-assets");
    assert_eq!(resolved.frontmatter_format.source, ConfigSource::Cli);
    assert_eq!(resolved.ignore.source, ConfigSource::Cli);
    assert_eq!(resolved.search.tokenizer.source, ConfigSource::Cli);
    assert_eq!(resolved.naming.template.source, ConfigSource::Cli);
    assert_eq!(resolved.attachments.directory.source, ConfigSource::Cli);
    assert!(resolved.frontmatter_format.env_var.is_none());
}

#[test]
fn env_empty_ignore_and_invalid_values_are_handled() {
    let dir = TempDir::new().unwrap();
    let cli = ConfigOverrides::default();
    let env = env_lookup(&[("MICA_IGNORE", " , ")]);
    let (config, resolved) = resolve_vault_config(dir.path(), &cli, env).unwrap();
    assert!(config.ignore.is_empty());
    assert_eq!(resolved.ignore.source, ConfigSource::Env);

    let env = env_lookup(&[("MICA_FRONTMATTER_FORMAT", "xml")]);
    assert!(matches!(
        resolve_vault_config(dir.path(), &cli, env),
        Err(MicaError::InvalidOperation(_))
    ));
    let env = env_lookup(&[("MICA_SEARCH_TOKENIZER", "bogus")]);
    assert!(matches!(
        resolve_vault_config(dir.path(), &cli, env),
        Err(MicaError::InvalidOperation(_))
    ));
    let env = env_lookup(&[("MICA_NAMING_TEMPLATE", "  ")]);
    assert!(matches!(
        resolve_vault_config(dir.path(), &cli, env),
        Err(MicaError::InvalidOperation(_))
    ));
    let env = env_lookup(&[("MICA_ATTACHMENTS_DIR", "../escape")]);
    assert!(matches!(
        resolve_vault_config(dir.path(), &cli, env),
        Err(MicaError::InvalidOperation(_))
    ));
}

#[test]
fn diff_write_only_changed_keys_and_removes_defaults() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    let config_path = root.join(CONFIG_FILE_NAME);
    let cli = ConfigOverrides::default();

    let patch = VaultConfigPatch {
        attachments: Some(mica_core::AttachmentsConfigPatch {
            directory: Some("files".to_owned()),
            ..Default::default()
        }),
        ..VaultConfigPatch::default()
    };
    let (config, resolved) = apply_config_patch(root, &cli, no_env, &patch).unwrap();
    assert_eq!(config.attachments.directory, "files");
    assert_eq!(resolved.attachments.directory.source, ConfigSource::File);
    assert_eq!(resolved.search.tokenizer.source, ConfigSource::Default);
    let raw = fs::read_to_string(&config_path).unwrap();
    assert!(raw.contains("[attachments]"));
    assert!(raw.contains("directory = \"files\""));
    assert!(!raw.contains("search"));
    assert!(!raw.contains("naming"));
    assert!(!raw.contains("frontmatter_format"));
    assert!(!raw.contains("ignore"));

    let patch = VaultConfigPatch {
        search: Some(SearchConfigPatch {
            tokenizer: Some(TokenizerKind::Trigram),
            ..Default::default()
        }),
        ..VaultConfigPatch::default()
    };
    apply_config_patch(root, &cli, no_env, &patch).unwrap();
    let raw = fs::read_to_string(&config_path).unwrap();
    assert!(raw.contains("[search]"));
    assert!(raw.contains("tokenizer = \"trigram\""));
    assert!(raw.contains("[attachments]"));

    let patch = VaultConfigPatch {
        attachments: Some(mica_core::AttachmentsConfigPatch {
            directory: Some("Assets".to_owned()),
            ..Default::default()
        }),
        ..VaultConfigPatch::default()
    };
    apply_config_patch(root, &cli, no_env, &patch).unwrap();
    let raw = fs::read_to_string(&config_path).unwrap();
    assert!(!raw.contains("[attachments]"));
    assert!(raw.contains("[search]"));

    let patch = VaultConfigPatch {
        search: Some(SearchConfigPatch {
            tokenizer: Some(TokenizerKind::CjkBigram),
            ..Default::default()
        }),
        ..VaultConfigPatch::default()
    };
    apply_config_patch(root, &cli, no_env, &patch).unwrap();
    assert!(!config_path.exists());
}

#[test]
fn diff_write_supports_all_fields_and_removes_empty_file() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    let cli = ConfigOverrides::default();
    let patch = VaultConfigPatch {
        timezone: None,
        locale: None,
        frontmatter_format: Some("toml".to_owned()),
        ignore: Some(vec!["drafts".to_owned(), "*.tmp.md".to_owned()]),
        search: Some(SearchConfigPatch {
            tokenizer: Some(TokenizerKind::Unicode61),
            ..Default::default()
        }),
        naming: Some(NamingConfigPatch {
            template: Some("{{date}}-{{slug}}".to_owned()),
        }),
        attachments: Some(mica_core::AttachmentsConfigPatch {
            directory: Some("files".to_owned()),
            ..Default::default()
        }),
        templates: None,
        inbox: None,
        history: None,
    };
    let (config, resolved) = apply_config_patch(root, &cli, no_env, &patch).unwrap();
    assert_eq!(config.frontmatter_format, FrontmatterFormat::Toml);
    assert_eq!(config.ignore.len(), 2);
    assert_eq!(config.search.tokenizer, TokenizerKind::Unicode61);
    assert_eq!(config.naming.template, "{{date}}-{{slug}}");
    assert_eq!(config.attachments.directory, "files");
    assert_eq!(resolved.frontmatter_format.source, ConfigSource::File);

    let reset = VaultConfigPatch {
        timezone: None,
        locale: None,
        frontmatter_format: Some("yaml".to_owned()),
        ignore: Some(Vec::new()),
        search: Some(SearchConfigPatch {
            tokenizer: Some(TokenizerKind::CjkBigram),
            ..Default::default()
        }),
        naming: Some(NamingConfigPatch {
            template: Some("{{slug}}".to_owned()),
        }),
        attachments: Some(mica_core::AttachmentsConfigPatch {
            directory: Some("Assets".to_owned()),
            ..Default::default()
        }),
        templates: None,
        inbox: None,
        history: None,
    };
    apply_config_patch(root, &cli, no_env, &reset).unwrap();
    assert!(!root.join(CONFIG_FILE_NAME).exists());
}

#[test]
fn conflicts_reject_env_and_cli_overrides_without_touching_disk() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    let config_path = root.join(CONFIG_FILE_NAME);
    let cli = ConfigOverrides::default();
    let env = env_lookup(&[("MICA_SEARCH_TOKENIZER", "trigram")]);

    let patch = VaultConfigPatch {
        search: Some(SearchConfigPatch {
            tokenizer: Some(TokenizerKind::Unicode61),
            ..Default::default()
        }),
        ..VaultConfigPatch::default()
    };
    let err = apply_config_patch(root, &cli, &env, &patch).unwrap_err();
    match err {
        MicaError::ConfigConflict(message) => {
            assert!(message.contains("search.tokenizer"), "{message}");
            assert!(message.contains("MICA_SEARCH_TOKENIZER"), "{message}");
        }
        other => panic!("expected ConfigConflict, got {other:?}"),
    }
    assert!(!config_path.exists());

    // Non-overridden field still succeeds.
    let patch = VaultConfigPatch {
        attachments: Some(mica_core::AttachmentsConfigPatch {
            directory: Some("files".to_owned()),
            ..Default::default()
        }),
        ..VaultConfigPatch::default()
    };
    let (_, resolved) = apply_config_patch(root, &cli, &env, &patch).unwrap();
    assert_eq!(resolved.attachments.directory.source, ConfigSource::File);
    assert_eq!(resolved.search.tokenizer.source, ConfigSource::Env);
    let before = fs::read_to_string(&config_path).unwrap();

    let cli = ConfigOverrides {
        attachments_directory: Some("cli-assets".to_owned()),
        ..ConfigOverrides::default()
    };
    let patch = VaultConfigPatch {
        attachments: Some(mica_core::AttachmentsConfigPatch {
            directory: Some("other/".to_owned()),
            ..Default::default()
        }),
        ..VaultConfigPatch::default()
    };
    let err = apply_config_patch(root, &cli, no_env, &patch).unwrap_err();
    match err {
        MicaError::ConfigConflict(message) => {
            assert!(message.contains("attachments.directory"), "{message}");
            assert!(message.contains("CLI"), "{message}");
        }
        other => panic!("expected ConfigConflict, got {other:?}"),
    }
    assert_eq!(fs::read_to_string(&config_path).unwrap(), before);
}

#[test]
fn file_frontmatter_format_stays_strict_lowercase() {
    let dir = TempDir::new().unwrap();
    write_file(
        dir.path(),
        CONFIG_FILE_NAME,
        "frontmatter_format = \"YAML\"\n",
    );
    assert!(matches!(
        VaultConfig::load(dir.path()),
        Err(MicaError::Config { .. })
    ));
}

#[test]
fn patch_trims_attachments_directory_before_writing() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    let patch = VaultConfigPatch {
        attachments: Some(mica_core::AttachmentsConfigPatch {
            directory: Some("  files/  ".to_owned()),
            ..Default::default()
        }),
        ..VaultConfigPatch::default()
    };
    let (config, _) =
        apply_config_patch(root, &ConfigOverrides::default(), no_env, &patch).unwrap();
    assert_eq!(config.attachments.directory, "files");
    let raw = fs::read_to_string(root.join(CONFIG_FILE_NAME)).unwrap();
    assert!(raw.contains("directory = \"files\""));
}

#[test]
fn invalid_patch_values_leave_disk_untouched() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    let cli = ConfigOverrides::default();
    for patch in [
        VaultConfigPatch {
            frontmatter_format: Some("xml".to_owned()),
            ..VaultConfigPatch::default()
        },
        VaultConfigPatch {
            naming: Some(NamingConfigPatch {
                template: Some(" ".to_owned()),
            }),
            ..VaultConfigPatch::default()
        },
        VaultConfigPatch {
            attachments: Some(mica_core::AttachmentsConfigPatch {
                directory: Some("../escape".to_owned()),
                ..Default::default()
            }),
            ..VaultConfigPatch::default()
        },
        VaultConfigPatch {
            ignore: Some(vec!["[unclosed".to_owned()]),
            ..VaultConfigPatch::default()
        },
    ] {
        let err = apply_config_patch(root, &cli, no_env, &patch).unwrap_err();
        assert!(matches!(err, MicaError::InvalidOperation(_)), "{err:?}");
        assert!(!root.join(CONFIG_FILE_NAME).exists());
    }
}

#[test]
fn patch_rejects_unknown_fields() {
    assert!(serde_json::from_str::<VaultConfigPatch>(r#"{"auth":{"token":"x"}}"#).is_err());
    assert!(
        serde_json::from_str::<VaultConfigPatch>(r#"{"search":{"tokenizer":"trigram","bogus":1}}"#)
            .is_err()
    );
    assert!(
        serde_json::from_str::<VaultConfigPatch>(r#"{"attachments":{"dir":"files/","x":1}}"#)
            .is_err()
    );
    assert!(serde_json::from_str::<VaultConfigPatch>(r#"{"naming":{"nope":1}}"#).is_err());
}

#[test]
fn live_vault_update_config_reloads_atomically() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "seed.md", "# Seed\n");
    let (vault, _) = LiveVault::open(root).unwrap();
    let resolved = vault.resolved_config().unwrap();
    assert_eq!(resolved.search.tokenizer.value, TokenizerKind::CjkBigram);
    assert_eq!(resolved.attachments.directory.value, "Assets");

    let patch = VaultConfigPatch {
        search: Some(SearchConfigPatch {
            tokenizer: Some(TokenizerKind::Trigram),
            ..Default::default()
        }),
        attachments: Some(mica_core::AttachmentsConfigPatch {
            directory: Some("files".to_owned()),
            ..Default::default()
        }),
        ..VaultConfigPatch::default()
    };
    let resolved = vault.update_config(patch).unwrap();
    assert_eq!(resolved.search.tokenizer.source, ConfigSource::File);
    assert_eq!(resolved.attachments.directory.value, "files");
    let live = vault.config().unwrap();
    assert_eq!(live.search.tokenizer, TokenizerKind::Trigram);
    assert_eq!(live.attachments.directory, "files");
    assert!(root.join(CONFIG_FILE_NAME).exists());

    let reset = VaultConfigPatch {
        search: Some(SearchConfigPatch {
            tokenizer: Some(TokenizerKind::CjkBigram),
            ..Default::default()
        }),
        attachments: Some(mica_core::AttachmentsConfigPatch {
            directory: Some("Assets".to_owned()),
            ..Default::default()
        }),
        ..VaultConfigPatch::default()
    };
    vault.update_config(reset).unwrap();
    assert!(!root.join(CONFIG_FILE_NAME).exists());
    assert_eq!(
        vault.config().unwrap().search.tokenizer,
        TokenizerKind::CjkBigram
    );
}
