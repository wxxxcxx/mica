//! Batch H3 core tests: credential boundaries, strict config parsing and resolved overrides.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;

use mica_core::{
    CONFIG_FILE_NAME, ConfigOverrides, HistoryConfig, HistoryConfigPatch, MicaError, VaultConfig,
    VaultConfigPatch, apply_config_patch, push_vault_remote, resolve_vault_config,
};
use tempfile::TempDir;

fn no_env(_: &str) -> Option<String> {
    None
}

#[test]
fn history_remote_rejects_embedded_credentials_from_file_env_and_patch() {
    let secret_remotes = [
        ("https://user:s3cr3tpass@example.com/repo.git", "s3cr3tpass"),
        (
            "https://ghp_SECRETTOKEN@example.com/repo.git",
            "ghp_SECRETTOKEN",
        ),
        (
            "https://example.com/repo.git?token=QUERYSECRET",
            "QUERYSECRET",
        ),
    ];
    for (remote, secret) in secret_remotes {
        let dir = TempDir::new().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join(".mica")).unwrap();
        fs::write(
            root.join(CONFIG_FILE_NAME),
            format!("[history]\nremote = \"{remote}\"\n"),
        )
        .unwrap();
        let err = VaultConfig::load(root).unwrap_err();
        assert!(
            matches!(&err, MicaError::InvalidOperation(message) if message.contains("git credentials")),
            "{err}"
        );
        let debug = format!("{err:?}");
        assert!(!debug.contains(secret), "{debug}");
        let message = err.to_string();
        assert!(!message.contains(secret), "{message}");
        assert!(!message.contains("example.com"), "{message}");

        let err = resolve_vault_config(root, &ConfigOverrides::default(), no_env).unwrap_err();
        let message = err.to_string();
        assert!(message.contains("git credentials"), "{message}");
        assert!(!message.contains(secret), "{message}");

        let env_err = resolve_vault_config(root, &ConfigOverrides::default(), |key| {
            (key == "MICA_HISTORY_REMOTE").then(|| remote.to_owned())
        })
        .unwrap_err();
        let env_message = env_err.to_string();
        assert!(env_message.contains("git credentials"), "{env_message}");
        assert!(!env_message.contains(secret), "{env_message}");
    }

    for (remote, secret) in [
        (
            "https://ghp_SECRETTOKEN@example.com/repo.git",
            "ghp_SECRETTOKEN",
        ),
        (
            "https://example.com/repo.git?token=QUERYSECRET",
            "QUERYSECRET",
        ),
    ] {
        let fresh = TempDir::new().unwrap();
        let patch = VaultConfigPatch {
            history: Some(HistoryConfigPatch {
                remote: Some(remote.to_owned()),
                ..Default::default()
            }),
            ..Default::default()
        };
        let err = apply_config_patch(fresh.path(), &ConfigOverrides::default(), no_env, &patch)
            .unwrap_err();
        let message = err.to_string();
        assert!(
            matches!(&err, MicaError::InvalidOperation(message) if message.contains("git credentials")),
            "{err}"
        );
        assert!(!message.contains(secret), "{message}");
        assert!(!fresh.path().join(CONFIG_FILE_NAME).exists());

        let env_err = resolve_vault_config(fresh.path(), &ConfigOverrides::default(), |key| {
            (key == "MICA_HISTORY_REMOTE").then(|| remote.to_owned())
        })
        .unwrap_err();
        assert!(!env_err.to_string().contains(secret));
    }

    for clean in [
        "https://example.com/repo.git",
        "https://example.com/repo.git?foo=bar",
        "ssh://git@github.com/org/repo.git",
        "git@github.com:org/repo.git",
    ] {
        let fresh = TempDir::new().unwrap();
        let patch = VaultConfigPatch {
            history: Some(HistoryConfigPatch {
                remote: Some(clean.to_owned()),
                ..Default::default()
            }),
            ..Default::default()
        };
        apply_config_patch(fresh.path(), &ConfigOverrides::default(), no_env, &patch).unwrap();
        let config = VaultConfig::load(fresh.path()).unwrap();
        assert_eq!(config.history.remote.as_deref(), Some(clean));
    }
}

#[test]
fn config_save_and_debug_mask_history_remote() {
    let dir = TempDir::new().unwrap();
    let history = HistoryConfig {
        remote: Some("https://user:s3cr3tpass@example.com/repo.git?token=QUERYSECRET".to_owned()),
        ..Default::default()
    };
    let history_debug = format!("{history:?}");
    assert!(!history_debug.contains("s3cr3tpass"), "{history_debug}");
    assert!(!history_debug.contains("QUERYSECRET"), "{history_debug}");
    assert!(
        history_debug.contains("https://***@example.com/repo.git?token=***"),
        "{history_debug}"
    );

    let config = VaultConfig {
        history: history.clone(),
        ..Default::default()
    };
    let config_debug = format!("{config:?}");
    assert!(!config_debug.contains("s3cr3tpass"), "{config_debug}");
    assert!(!config_debug.contains("QUERYSECRET"), "{config_debug}");
    assert!(
        config_debug.contains("https://***@example.com/repo.git?token=***"),
        "{config_debug}"
    );
    let err = config.save(dir.path()).unwrap_err();
    let message = err.to_string();
    assert!(message.contains("git credentials"), "{message}");
    assert!(!message.contains("s3cr3tpass"), "{message}");
    assert!(!dir.path().join(CONFIG_FILE_NAME).exists());

    let clean = HistoryConfig {
        remote: Some("ssh://git@github.com/org/repo.git".to_owned()),
        ..Default::default()
    };
    assert!(format!("{clean:?}").contains("ssh://git@github.com/org/repo.git"));
    let clean_config = VaultConfig {
        history: clean,
        ..Default::default()
    };
    assert!(format!("{clean_config:?}").contains("ssh://git@github.com/org/repo.git"));
}

#[test]
fn push_vault_remote_rejects_credentials_without_invoking_git() {
    let dir = TempDir::new().unwrap();
    let missing_vault = dir.path().join("does-not-exist");
    for (remote, secret) in [
        ("https://user:s3cr3tpass@example.com/repo.git", "s3cr3tpass"),
        (
            "https://ghp_SECRETTOKEN@example.com/repo.git",
            "ghp_SECRETTOKEN",
        ),
        (
            "https://example.com/repo.git?token=QUERYSECRET",
            "QUERYSECRET",
        ),
    ] {
        let error = push_vault_remote(&missing_vault, remote).unwrap();
        assert!(error.contains("git credentials"), "{error}");
        assert!(!error.contains(secret), "{error}");
        assert!(!error.contains("failed to run git"), "{error}");
    }
}

#[test]
fn config_toml_rejects_unknown_top_level_and_nested_keys() {
    for raw in [
        "typo = true\n",
        "[search]\ntokneizer = \"trigram\"\n",
        "[history]\nauto_commit_typo = false\n",
        "[attachments]\ndirectory_typo = \"assets\"\n",
    ] {
        let dir = TempDir::new().unwrap();
        fs::create_dir_all(dir.path().join(".mica")).unwrap();
        fs::write(dir.path().join(CONFIG_FILE_NAME), raw).unwrap();
        let err = VaultConfig::load(dir.path()).unwrap_err();
        assert!(
            matches!(err, MicaError::Config { .. }),
            "{raw:?} -> {err:?}"
        );
    }
}
