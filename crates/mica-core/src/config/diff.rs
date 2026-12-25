//! Diff-based writes of `.mica/config.toml`: only non-default keys are persisted.

use std::fs;
use std::path::Path;

use toml_edit::{DocumentMut, value};

use crate::error::MicaError;

use super::resolved::{ConfigOverrides, ConfigSource, VaultConfigPatch, resolve_vault_config};
use super::{
    NamingConfig, TEMPLATES_DIRECTORY, VaultConfig, config_file_path, frontmatter_format_str,
    park_legacy_config_file, parse_frontmatter_format, readable_config_path,
    write_config_atomically,
};

/// Apply a partial config patch to `.mica/config.toml`, then return the re-resolved config.
///
/// Fields overridden by an environment variable or CLI flag are rejected with
/// [`MicaError::ConfigConflict`]; only non-default values are written to disk.
pub fn apply_config_patch(
    vault_root: &Path,
    cli: &ConfigOverrides,
    env_lookup: impl Fn(&str) -> Option<String>,
    patch: &VaultConfigPatch,
) -> Result<(VaultConfig, super::ResolvedVaultConfig), MicaError> {
    let _lock = crate::store::lock_vault_root(vault_root)?;
    let (file, rendered) = plan_config_patch(vault_root, cli, &env_lookup, patch)?;
    persist_config_rendered(vault_root, &rendered)?;
    if vault_root.join(".git").exists() {
        crate::history::sync_mica_gitignore(vault_root, &file.attachments.directory)?;
    }
    let (config, resolved) = resolve_vault_config(vault_root, cli, &env_lookup)?;
    Ok((config, resolved))
}

/// Validate a config patch and render the new `.mica/config.toml` without touching disk.
pub(crate) fn plan_config_patch(
    vault_root: &Path,
    cli: &ConfigOverrides,
    env_lookup: impl Fn(&str) -> Option<String>,
    patch: &VaultConfigPatch,
) -> Result<(VaultConfig, String), MicaError> {
    let (_, current) = resolve_vault_config(vault_root, cli, &env_lookup)?;
    check_conflicts(patch, &current)?;

    let mut file = VaultConfig::load(vault_root)?;
    apply_patch_to_config(&mut file, patch)?;
    file.validate(vault_root)?;

    let path = readable_config_path(vault_root);
    let mut doc = load_document(&path)?;
    write_diff(&mut doc, &file);
    Ok((file, doc.to_string()))
}

/// Persist already-rendered `.mica/config.toml` content (or remove it when empty).
pub(crate) fn persist_config_rendered(vault_root: &Path, rendered: &str) -> Result<(), MicaError> {
    let _lock = crate::store::lock_vault_root(vault_root)?;
    let path = config_file_path(vault_root);
    persist_rendered(vault_root, &path, rendered)
}

fn check_conflicts(
    patch: &VaultConfigPatch,
    current: &super::ResolvedVaultConfig,
) -> Result<(), MicaError> {
    if patch.timezone.is_some() {
        reject_override("timezone", &current.timezone)?;
    }
    if patch.locale.is_some() {
        reject_override("locale", &current.locale)?;
    }
    if patch.frontmatter_format.is_some() {
        reject_override("frontmatter_format", &current.frontmatter_format)?;
    }
    if patch.ignore.is_some() {
        reject_override("ignore", &current.ignore)?;
    }
    if let Some(search) = &patch.search {
        if search.tokenizer.is_some() {
            reject_override("search.tokenizer", &current.search.tokenizer)?;
        }
        if search.aliases.is_some() {
            reject_override("search.aliases", &current.search.aliases)?;
        }
        if search.tags.is_some() {
            reject_override("search.tags", &current.search.tags)?;
        }
        if search.attachments.is_some() {
            reject_override("search.attachments", &current.search.attachments)?;
        }
    }
    if let Some(naming) = &patch.naming
        && naming.template.is_some()
    {
        reject_override("naming.template", &current.naming.template)?;
    }
    if let Some(attachments) = &patch.attachments {
        if attachments.directory.is_some() {
            reject_override("attachments.directory", &current.attachments.directory)?;
        }
        if attachments.paste_image.is_some() {
            reject_override("attachments.paste_image", &current.attachments.paste_image)?;
        }
    }
    if let Some(inbox) = &patch.inbox
        && inbox.directory.is_some()
    {
        reject_override("inbox.directory", &current.inbox.directory)?;
    }
    if let Some(history) = &patch.history {
        if history.remote.is_some() {
            reject_override("history.remote", &current.history.remote)?;
        }
        if history.auto_push.is_some() {
            reject_override("history.auto_push", &current.history.auto_push)?;
        }
        if history.auto_commit.is_some() {
            reject_override("history.auto_commit", &current.history.auto_commit)?;
        }
    }
    Ok(())
}

fn reject_override<T>(key: &str, field: &super::ConfigField<T>) -> Result<(), MicaError> {
    match field.source {
        ConfigSource::Env => {
            let env_var = field.env_var.as_deref().unwrap_or("MICA_*");
            Err(MicaError::ConfigConflict(format!(
                "config field '{key}' is overridden by environment variable {env_var}"
            )))
        }
        ConfigSource::Cli => Err(MicaError::ConfigConflict(format!(
            "config field '{key}' is overridden by CLI flag"
        ))),
        ConfigSource::File | ConfigSource::Default => Ok(()),
    }
}

fn apply_patch_to_config(
    config: &mut VaultConfig,
    patch: &VaultConfigPatch,
) -> Result<(), MicaError> {
    if let Some(timezone) = &patch.timezone {
        config.timezone = timezone.trim().to_owned();
    }
    if let Some(locale) = &patch.locale {
        let parsed = crate::timezone::parse_vault_locale(locale)?;
        config.locale = crate::timezone::vault_locale_str(parsed).to_owned();
    }
    if let Some(raw) = &patch.frontmatter_format {
        let parsed = parse_frontmatter_format(raw).ok_or_else(|| {
            MicaError::InvalidOperation(format!("invalid frontmatter_format: {raw}"))
        })?;
        config.frontmatter_format = parsed;
    }
    if let Some(ignore) = &patch.ignore {
        config.ignore = ignore.clone();
    }
    if let Some(search) = &patch.search {
        if let Some(tokenizer) = search.tokenizer {
            config.search.tokenizer = tokenizer;
        }
        if let Some(aliases) = search.aliases {
            config.search.aliases = aliases;
        }
        if let Some(tags) = search.tags {
            config.search.tags = tags;
        }
        if let Some(attachments) = search.attachments {
            config.search.attachments = attachments;
        }
    }
    if let Some(naming) = &patch.naming
        && let Some(template) = &naming.template
    {
        config.naming = NamingConfig {
            template: template.clone(),
        };
    }
    if let Some(attachments) = &patch.attachments {
        if let Some(directory) = &attachments.directory {
            config.attachments.directory = directory.trim().trim_end_matches('/').to_owned();
        }
        if let Some(paste_image) = attachments.paste_image {
            config.attachments.paste_image = paste_image;
        }
    }
    if let Some(templates) = &patch.templates
        && let Some(directory) = &templates.directory
        && directory.trim().trim_matches('/') != TEMPLATES_DIRECTORY
    {
        return Err(MicaError::InvalidOperation(format!(
            "templates directory is fixed at {TEMPLATES_DIRECTORY} and cannot be configured"
        )));
    }
    if let Some(inbox) = &patch.inbox
        && let Some(directory) = &inbox.directory
    {
        config.inbox.directory = directory.trim().trim_end_matches('/').to_owned();
    }
    if let Some(history) = &patch.history {
        if let Some(remote) = &history.remote {
            let trimmed = remote.trim();
            super::validate_history_remote_credentials(trimmed)?;
            config.history.remote = (!trimmed.is_empty()).then(|| trimmed.to_owned());
        }
        if let Some(auto_push) = history.auto_push {
            config.history.auto_push = auto_push;
        }
        if let Some(auto_commit) = history.auto_commit {
            config.history.auto_commit = auto_commit;
        }
    }
    Ok(())
}

fn load_document(path: &Path) -> Result<DocumentMut, MicaError> {
    match fs::read_to_string(path) {
        Ok(raw) => raw.parse::<DocumentMut>().map_err(|err| MicaError::Config {
            path: path.to_path_buf(),
            message: err.to_string(),
        }),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(DocumentMut::new()),
        Err(source) => Err(MicaError::Io {
            path: path.to_path_buf(),
            source,
        }),
    }
}

/// Rewrite the managed keys in `doc`, keeping only values differing from defaults.
fn write_diff(doc: &mut DocumentMut, file: &VaultConfig) {
    let defaults = VaultConfig::default();
    let root = doc.as_table_mut();

    if file.timezone != defaults.timezone {
        root["timezone"] = value(file.timezone.as_str());
    } else {
        root.remove("timezone");
    }
    if file.locale != defaults.locale {
        root["locale"] = value(file.locale.as_str());
    } else {
        root.remove("locale");
    }

    if file.frontmatter_format != defaults.frontmatter_format {
        root["frontmatter_format"] = value(frontmatter_format_str(file.frontmatter_format));
    } else {
        root.remove("frontmatter_format");
    }

    if file.ignore != defaults.ignore {
        let mut array = toml_edit::Array::new();
        for pattern in &file.ignore {
            array.push(pattern.as_str());
        }
        root["ignore"] = value(array);
    } else {
        root.remove("ignore");
    }

    let tokenizer = (file.search.tokenizer != defaults.search.tokenizer)
        .then(|| file.search.tokenizer.as_str());
    set_section_string(root, "search", "tokenizer", tokenizer);
    set_section_bool_optional(
        root,
        "search",
        "aliases",
        (file.search.aliases != defaults.search.aliases).then_some(file.search.aliases),
    );
    set_section_bool_optional(
        root,
        "search",
        "tags",
        (file.search.tags != defaults.search.tags).then_some(file.search.tags),
    );
    set_section_bool_optional(
        root,
        "search",
        "attachments",
        (file.search.attachments != defaults.search.attachments).then_some(file.search.attachments),
    );

    let template =
        (file.naming.template != defaults.naming.template).then_some(file.naming.template.as_str());
    set_section_string(root, "naming", "template", template);

    // Legacy `dir` key is always dropped; `directory` is diff-written.
    set_section_string(root, "attachments", "dir", None);
    let attachments_directory = (file.attachments.directory != defaults.attachments.directory)
        .then_some(file.attachments.directory.as_str());
    set_section_string(root, "attachments", "directory", attachments_directory);
    set_section_bool_optional(
        root,
        "attachments",
        "paste_image",
        (file.attachments.paste_image != defaults.attachments.paste_image)
            .then_some(file.attachments.paste_image),
    );

    // Templates live in `.mica/templates`; the legacy section is dropped.
    root.remove("templates");
    let inbox_directory =
        (file.inbox.directory != defaults.inbox.directory).then_some(file.inbox.directory.as_str());
    set_section_string(root, "inbox", "directory", inbox_directory);

    set_section_string(root, "history", "remote", file.history.remote.as_deref());
    set_section_bool(root, "history", "auto_push", file.history.auto_push);
    set_section_bool_optional(
        root,
        "history",
        "auto_commit",
        (file.history.auto_commit != defaults.history.auto_commit)
            .then_some(file.history.auto_commit),
    );
}

fn set_section_string(
    root: &mut toml_edit::Table,
    section: &str,
    key: &str,
    new_value: Option<&str>,
) {
    match new_value {
        Some(text) => {
            if !root.contains_key(section) {
                root.insert(section, toml_edit::Item::Table(toml_edit::Table::new()));
            }
            if let Some(table) = root
                .get_mut(section)
                .and_then(toml_edit::Item::as_table_mut)
            {
                table[key] = value(text);
            }
        }
        None => {
            let mut empty = false;
            if let Some(table) = root
                .get_mut(section)
                .and_then(toml_edit::Item::as_table_mut)
            {
                table.remove(key);
                empty = table.is_empty();
            }
            if empty {
                root.remove(section);
            }
        }
    }
}

fn set_section_bool_optional(
    root: &mut toml_edit::Table,
    section: &str,
    key: &str,
    new_value: Option<bool>,
) {
    match new_value {
        Some(flag) => {
            if !root.contains_key(section) {
                root.insert(section, toml_edit::Item::Table(toml_edit::Table::new()));
            }
            if let Some(table) = root
                .get_mut(section)
                .and_then(toml_edit::Item::as_table_mut)
            {
                table[key] = value(flag);
            }
        }
        None => {
            let mut empty = false;
            if let Some(table) = root
                .get_mut(section)
                .and_then(toml_edit::Item::as_table_mut)
            {
                table.remove(key);
                empty = table.is_empty();
            }
            if empty {
                root.remove(section);
            }
        }
    }
}

fn set_section_bool(root: &mut toml_edit::Table, section: &str, key: &str, enabled: bool) {
    if enabled {
        if !root.contains_key(section) {
            root.insert(section, toml_edit::Item::Table(toml_edit::Table::new()));
        }
        if let Some(table) = root
            .get_mut(section)
            .and_then(toml_edit::Item::as_table_mut)
        {
            table[key] = value(true);
        }
        return;
    }
    let mut empty = false;
    if let Some(table) = root
        .get_mut(section)
        .and_then(toml_edit::Item::as_table_mut)
    {
        table.remove(key);
        empty = table.is_empty();
    }
    if empty {
        root.remove(section);
    }
}

fn persist_rendered(vault_root: &Path, path: &Path, rendered: &str) -> Result<(), MicaError> {
    if rendered.trim().is_empty() {
        let result = match fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(source) => Err(MicaError::Io {
                path: path.to_path_buf(),
                source,
            }),
        };
        if result.is_ok() {
            park_legacy_config_file(vault_root);
            let _ = crate::history::notify_vault_write(vault_root);
        }
        return result;
    }
    write_config_atomically(vault_root, path, rendered)?;
    park_legacy_config_file(vault_root);
    let _ = crate::history::notify_vault_write(vault_root);
    Ok(())
}
