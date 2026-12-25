//! Batch H3 core tests: credential boundaries, strict config parsing and resolved overrides.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;

use mica_core::{
    CONFIG_FILE_NAME, ConfigOverrides, HistoryConfigPatch, MicaError, VaultConfig,
    VaultConfigPatch, apply_config_patch, resolve_vault_config,
};
use tempfile::TempDir;

fn no_env(_: &str) -> Option<String> {
    None
}

#[test]
fn history_remote_masks_embedded_password_and_rejects_saving_one() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    fs::write(
        root.join(CONFIG_FILE_NAME),
        "[history]\nremote = \"https://user:secret@example.com/repo.git\"\n",
    )
    .unwrap();
    let (config, resolved) =
        resolve_vault_config(root, &ConfigOverrides::default(), no_env).unwrap();
    assert_eq!(
        config.history.remote.as_deref(),
        Some("https://user:secret@example.com/repo.git")
    );
    assert_eq!(
        resolved.history.remote.value.as_deref(),
        Some("https://user:***@example.com/repo.git")
    );
    let rendered = serde_json::to_string(&resolved).unwrap();
    assert!(!rendered.contains("secret"), "{rendered}");
    assert!(rendered.contains("user:***@example.com"), "{rendered}");

    let env_masked = resolve_vault_config(root, &ConfigOverrides::default(), |key| {
        (key == "MICA_HISTORY_REMOTE")
            .then(|| "https://token:envsecret@example.com/repo.git".to_owned())
    })
    .unwrap()
    .1;
    assert_eq!(
        env_masked.history.remote.value.as_deref(),
        Some("https://token:***@example.com/repo.git")
    );

    let fresh = TempDir::new().unwrap();
    let patch = VaultConfigPatch {
        history: Some(HistoryConfigPatch {
            remote: Some("https://user:secret@example.com/repo.git".to_owned()),
            ..Default::default()
        }),
        ..Default::default()
    };
    let err =
        apply_config_patch(fresh.path(), &ConfigOverrides::default(), no_env, &patch).unwrap_err();
    assert!(
        matches!(&err, MicaError::InvalidOperation(message) if message.contains("git credentials")),
        "{err}"
    );
    assert!(!fresh.path().join(CONFIG_FILE_NAME).exists());

    let ssh_patch = VaultConfigPatch {
        history: Some(HistoryConfigPatch {
            remote: Some("ssh://git@github.com/org/repo.git".to_owned()),
            ..Default::default()
        }),
        ..Default::default()
    };
    apply_config_patch(
        fresh.path(),
        &ConfigOverrides::default(),
        no_env,
        &ssh_patch,
    )
    .unwrap();
}

#[test]
fn mica_toml_rejects_unknown_top_level_and_nested_keys() {
    for raw in [
        "typo = true\n",
        "[search]\ntokneizer = \"trigram\"\n",
        "[history]\nauto_commit_typo = false\n",
        "[attachments]\ndirectory = \"assets\"\n",
    ] {
        let dir = TempDir::new().unwrap();
        fs::write(dir.path().join(CONFIG_FILE_NAME), raw).unwrap();
        let err = VaultConfig::load(dir.path()).unwrap_err();
        assert!(
            matches!(err, MicaError::Config { .. }),
            "{raw:?} -> {err:?}"
        );
    }
}
