//! Config precedence (`cli > env > file > default`) and shared resolved-config DTOs.

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::MicaError;

use super::file_keys::FileKeys;
pub use super::patch::VaultConfigPatch;
use super::{
    AttachmentsConfig, HistoryConfig, InboxConfig, NamingConfig, SearchConfig, TEMPLATES_DIRECTORY,
    TemplatesConfig, TokenizerKind, VaultConfig, parse_frontmatter_format,
    validate_attachments_directory, validate_inbox_directory,
};

const ENV_TIMEZONE: &str = "MICA_TIMEZONE";
const ENV_LOCALE: &str = "MICA_LOCALE";
const ENV_FRONTMATTER_FORMAT: &str = "MICA_FRONTMATTER_FORMAT";
const ENV_IGNORE: &str = "MICA_IGNORE";
const ENV_SEARCH_TOKENIZER: &str = "MICA_SEARCH_TOKENIZER";
const ENV_SEARCH_ALIASES: &str = "MICA_SEARCH_ALIASES";
const ENV_SEARCH_TAGS: &str = "MICA_SEARCH_TAGS";
const ENV_SEARCH_ATTACHMENTS: &str = "MICA_SEARCH_ATTACHMENTS";
const ENV_NAMING_TEMPLATE: &str = "MICA_NAMING_TEMPLATE";
const ENV_ATTACHMENTS_DIRECTORY: &str = "MICA_ATTACHMENTS_DIRECTORY";
const ENV_ATTACHMENTS_DIR_LEGACY: &str = "MICA_ATTACHMENTS_DIR";
const ENV_ATTACHMENTS_PASTE_IMAGE: &str = "MICA_ATTACHMENTS_PASTE_IMAGE";
const ENV_TEMPLATES_DIRECTORY: &str = "MICA_TEMPLATES_DIRECTORY";
const ENV_TEMPLATES_DIR_LEGACY: &str = "MICA_TEMPLATES_DIR";
const ENV_INBOX_DIRECTORY: &str = "MICA_INBOX_DIRECTORY";
const ENV_HISTORY_REMOTE: &str = "MICA_HISTORY_REMOTE";
const ENV_HISTORY_AUTO_PUSH: &str = "MICA_HISTORY_AUTO_PUSH";
const ENV_HISTORY_AUTO_COMMIT: &str = "MICA_HISTORY_AUTO_COMMIT";

const AUTO_PUSH_BLOCKED_REASON: &str = concat!(
    "auto-push is blocked because history.auto_push or history.remote came from the vault's ",
    ".mica/config.toml file; only the local commit was recorded. Set MICA_HISTORY_AUTO_PUSH=1 in the ",
    "deployment environment to confirm pushing this vault"
);

/// Where an effective configuration value came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConfigSource {
    Cli,
    Env,
    File,
    Default,
}

/// One effective configuration value annotated with its origin.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConfigField<T> {
    pub value: T,
    pub source: ConfigSource,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub env_var: Option<String>,
}

/// Resolved search settings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResolvedSearchConfig {
    pub tokenizer: ConfigField<TokenizerKind>,
    pub aliases: ConfigField<bool>,
    pub tags: ConfigField<bool>,
    pub attachments: ConfigField<bool>,
}

/// Resolved naming settings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResolvedNamingConfig {
    pub template: ConfigField<String>,
}

/// Resolved attachment settings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResolvedAttachmentsConfig {
    pub directory: ConfigField<String>,
    pub paste_image: ConfigField<bool>,
}

/// Resolved template settings (fixed at `.mica/templates`, read-only).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResolvedTemplatesConfig {
    pub directory: ConfigField<String>,
}

/// Resolved inbox settings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResolvedInboxConfig {
    pub directory: ConfigField<String>,
}

/// Resolved version history settings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResolvedHistoryConfig {
    pub remote: ConfigField<Option<String>>,
    pub auto_push: ConfigField<bool>,
    pub auto_commit: ConfigField<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auto_push_blocked_reason: Option<String>,
}

/// Effective vault configuration with per-field origin metadata.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResolvedVaultConfig {
    pub timezone: ConfigField<String>,
    pub locale: ConfigField<String>,
    pub frontmatter_format: ConfigField<String>,
    pub ignore: ConfigField<Vec<String>>,
    pub search: ResolvedSearchConfig,
    pub naming: ResolvedNamingConfig,
    pub attachments: ResolvedAttachmentsConfig,
    pub templates: ResolvedTemplatesConfig,
    pub inbox: ResolvedInboxConfig,
    pub history: ResolvedHistoryConfig,
}

/// Highest-priority programmatic overrides (typically CLI flags).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ConfigOverrides {
    pub frontmatter_format: Option<crate::model::FrontmatterFormat>,
    pub ignore: Option<Vec<String>>,
    pub search_tokenizer: Option<TokenizerKind>,
    pub naming_template: Option<String>,
    pub attachments_directory: Option<String>,
    pub inbox_directory: Option<String>,
}

/// Resolve the effective config from disk plus injected env lookup.
pub fn resolve_vault_config(
    vault_root: &Path,
    cli: &ConfigOverrides,
    env_lookup: impl Fn(&str) -> Option<String>,
) -> Result<(VaultConfig, ResolvedVaultConfig), MicaError> {
    // Opening a vault migrates the legacy layout (config file, templates,
    // inbox/assets directory names) before anything reads it.
    let env_templates =
        env_lookup(ENV_TEMPLATES_DIRECTORY).or_else(|| env_lookup(ENV_TEMPLATES_DIR_LEGACY));
    super::migration::migrate_with_env(
        vault_root,
        env_templates.clone(),
        env_lookup(ENV_INBOX_DIRECTORY).is_some(),
        env_lookup(ENV_ATTACHMENTS_DIRECTORY).is_some()
            || env_lookup(ENV_ATTACHMENTS_DIR_LEGACY).is_some(),
    )?;
    if let Some(raw) = &env_templates
        && raw.trim().trim_matches('/') != TEMPLATES_DIRECTORY
    {
        return Err(MicaError::InvalidOperation(format!(
            "templates directory is fixed at {TEMPLATES_DIRECTORY};              unset {ENV_TEMPLATES_DIRECTORY}/{ENV_TEMPLATES_DIR_LEGACY} (legacy templates were migrated)"
        )));
    }
    let file = VaultConfig::load(vault_root)?;
    let keys = FileKeys::load(vault_root)?;
    let defaults = VaultConfig::default();

    let timezone = resolve_field(
        None,
        ENV_TIMEZONE,
        &env_lookup,
        |raw| {
            let trimmed = raw.trim().to_owned();
            crate::timezone::validate_timezone(&trimmed)?;
            Ok(trimmed)
        },
        file.timezone.clone(),
        keys.timezone,
        defaults.timezone.clone(),
    )?;
    let locale = resolve_field(
        None,
        ENV_LOCALE,
        &env_lookup,
        |raw| {
            let parsed = crate::timezone::parse_vault_locale(&raw)?;
            Ok(crate::timezone::vault_locale_str(parsed).to_owned())
        },
        file.locale.clone(),
        keys.locale,
        defaults.locale.clone(),
    )?;
    let frontmatter_format = resolve_field(
        cli.frontmatter_format,
        ENV_FRONTMATTER_FORMAT,
        &env_lookup,
        |raw| {
            let trimmed = raw.trim();
            parse_frontmatter_format(trimmed).ok_or_else(|| {
                MicaError::InvalidOperation(format!("invalid {ENV_FRONTMATTER_FORMAT}: {trimmed}"))
            })
        },
        file.frontmatter_format,
        keys.frontmatter_format,
        defaults.frontmatter_format,
    )?;
    let ignore = resolve_field(
        cli.ignore.clone(),
        ENV_IGNORE,
        &env_lookup,
        |raw| Ok(parse_env_ignore(&raw)),
        file.ignore.clone(),
        keys.ignore,
        defaults.ignore.clone(),
    )?;
    let tokenizer = resolve_field(
        cli.search_tokenizer,
        ENV_SEARCH_TOKENIZER,
        &env_lookup,
        |raw| {
            TokenizerKind::parse(&raw).ok_or_else(|| {
                MicaError::InvalidOperation(format!(
                    "invalid {ENV_SEARCH_TOKENIZER}: {}",
                    raw.trim()
                ))
            })
        },
        file.search.tokenizer,
        keys.tokenizer,
        defaults.search.tokenizer,
    )?;
    let search_aliases = resolve_field(
        None,
        ENV_SEARCH_ALIASES,
        &env_lookup,
        |raw| parse_env_bool(ENV_SEARCH_ALIASES, &raw),
        file.search.aliases,
        keys.search_aliases,
        defaults.search.aliases,
    )?;
    let search_tags = resolve_field(
        None,
        ENV_SEARCH_TAGS,
        &env_lookup,
        |raw| parse_env_bool(ENV_SEARCH_TAGS, &raw),
        file.search.tags,
        keys.search_tags,
        defaults.search.tags,
    )?;
    let search_attachments = resolve_field(
        None,
        ENV_SEARCH_ATTACHMENTS,
        &env_lookup,
        |raw| parse_env_bool(ENV_SEARCH_ATTACHMENTS, &raw),
        file.search.attachments,
        keys.search_attachments,
        defaults.search.attachments,
    )?;
    let naming_template = resolve_field(
        cli.naming_template.clone(),
        ENV_NAMING_TEMPLATE,
        &env_lookup,
        |raw| {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Err(MicaError::InvalidOperation(format!(
                    "{ENV_NAMING_TEMPLATE} must not be empty"
                )));
            }
            Ok(trimmed.to_owned())
        },
        file.naming.template.clone(),
        keys.naming_template,
        defaults.naming.template.clone(),
    )?;
    let attachments_env = |key: &str| {
        if key == ENV_ATTACHMENTS_DIRECTORY {
            env_lookup(ENV_ATTACHMENTS_DIRECTORY).or_else(|| env_lookup(ENV_ATTACHMENTS_DIR_LEGACY))
        } else {
            env_lookup(key)
        }
    };
    let attachments_directory = resolve_field(
        cli.attachments_directory.clone(),
        ENV_ATTACHMENTS_DIRECTORY,
        &attachments_env,
        |raw| {
            let trimmed = raw.trim().trim_end_matches('/').to_owned();
            validate_attachments_directory(&trimmed)?;
            Ok(trimmed)
        },
        file.attachments
            .directory
            .trim()
            .trim_end_matches('/')
            .to_owned(),
        keys.attachments_directory,
        defaults.attachments.directory.clone(),
    )?;

    let attachments_paste_image = resolve_field(
        None,
        ENV_ATTACHMENTS_PASTE_IMAGE,
        &env_lookup,
        |raw| parse_env_bool(ENV_ATTACHMENTS_PASTE_IMAGE, &raw),
        file.attachments.paste_image,
        keys.attachments_paste_image,
        defaults.attachments.paste_image,
    )?;

    // Templates are fixed inside `.mica/`; the resolved field is read-only
    // metadata for display, never a configurable location.
    let templates_directory = ConfigField {
        value: TEMPLATES_DIRECTORY.to_owned(),
        source: ConfigSource::Default,
        env_var: None,
    };
    let inbox_directory = resolve_field(
        cli.inbox_directory.clone(),
        ENV_INBOX_DIRECTORY,
        &env_lookup,
        |raw| {
            let trimmed = raw.trim().trim_end_matches('/').to_owned();
            validate_inbox_directory(&trimmed)?;
            Ok(trimmed)
        },
        file.inbox.directory.trim().trim_end_matches('/').to_owned(),
        keys.inbox_directory,
        defaults.inbox.directory.clone(),
    )?;

    let history_remote = resolve_field(
        None,
        ENV_HISTORY_REMOTE,
        &env_lookup,
        |raw| {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            super::validate_history_remote_credentials(trimmed)?;
            Ok(Some(trimmed.to_owned()))
        },
        file.history.remote.clone(),
        keys.history_remote,
        defaults.history.remote.clone(),
    )?;
    let history_auto_push = resolve_field(
        None,
        ENV_HISTORY_AUTO_PUSH,
        &env_lookup,
        |raw| parse_env_bool(ENV_HISTORY_AUTO_PUSH, &raw),
        file.history.auto_push,
        keys.history_auto_push,
        defaults.history.auto_push,
    )?;
    let history_auto_commit = resolve_field(
        None,
        ENV_HISTORY_AUTO_COMMIT,
        &env_lookup,
        |raw| parse_env_bool(ENV_HISTORY_AUTO_COMMIT, &raw),
        file.history.auto_commit,
        keys.history_auto_commit,
        defaults.history.auto_commit,
    )?;

    let file_driven_push = history_auto_push.source == ConfigSource::File
        || history_remote.source == ConfigSource::File;
    let env_confirmed_push =
        history_auto_push.source == ConfigSource::Env && history_auto_push.value;
    let auto_push_blocked_reason = (history_auto_push.value
        && history_remote.value.is_some()
        && file_driven_push
        && !env_confirmed_push)
        .then(|| AUTO_PUSH_BLOCKED_REASON.to_owned());
    let effective_auto_push = history_auto_push.value && auto_push_blocked_reason.is_none();

    let config = VaultConfig {
        timezone: timezone.value.clone(),
        locale: locale.value.clone(),
        frontmatter_format: frontmatter_format.value,
        ignore: ignore.value.clone(),
        search: SearchConfig {
            tokenizer: tokenizer.value,
            aliases: search_aliases.value,
            tags: search_tags.value,
            attachments: search_attachments.value,
        },
        naming: NamingConfig {
            template: naming_template.value.clone(),
        },
        attachments: AttachmentsConfig {
            directory: attachments_directory.value.clone(),
            paste_image: attachments_paste_image.value,
        },
        templates: TemplatesConfig::default(),
        inbox: InboxConfig {
            directory: inbox_directory.value.clone(),
        },
        history: HistoryConfig {
            remote: history_remote.value.clone(),
            auto_push: effective_auto_push,
            auto_commit: history_auto_commit.value,
        },
        folders: file.folders.clone(),
        history_auto_push_blocked_reason: auto_push_blocked_reason.clone(),
    };
    config.validate(vault_root)?;
    let masked_history_remote = ConfigField {
        value: history_remote
            .value
            .as_deref()
            .map(super::mask_history_remote),
        source: history_remote.source,
        env_var: history_remote.env_var.clone(),
    };
    let resolved = ResolvedVaultConfig {
        timezone,
        locale,
        frontmatter_format: ConfigField {
            value: super::frontmatter_format_str(frontmatter_format.value).to_owned(),
            source: frontmatter_format.source,
            env_var: frontmatter_format.env_var,
        },
        ignore,
        search: ResolvedSearchConfig {
            tokenizer,
            aliases: search_aliases,
            tags: search_tags,
            attachments: search_attachments,
        },
        naming: ResolvedNamingConfig {
            template: naming_template,
        },
        attachments: ResolvedAttachmentsConfig {
            directory: attachments_directory,
            paste_image: attachments_paste_image,
        },
        templates: ResolvedTemplatesConfig {
            directory: templates_directory,
        },
        inbox: ResolvedInboxConfig {
            directory: inbox_directory,
        },
        history: ResolvedHistoryConfig {
            remote: masked_history_remote,
            auto_push: history_auto_push,
            auto_commit: history_auto_commit,
            auto_push_blocked_reason,
        },
    };
    Ok((config, resolved))
}

/// Resolve the effective config using the process environment.
pub fn resolve_vault_config_from_env(
    vault_root: &Path,
    cli: &ConfigOverrides,
) -> Result<(VaultConfig, ResolvedVaultConfig), MicaError> {
    resolve_vault_config(vault_root, cli, |key| std::env::var(key).ok())
}

/// Resolve one field according to `cli > env > file > default`.
fn resolve_field<T>(
    cli: Option<T>,
    env_name: &str,
    env_lookup: &impl Fn(&str) -> Option<String>,
    parse_env: impl FnOnce(String) -> Result<T, MicaError>,
    file_value: T,
    file_present: bool,
    default_value: T,
) -> Result<ConfigField<T>, MicaError> {
    if let Some(value) = cli {
        return Ok(ConfigField {
            value,
            source: ConfigSource::Cli,
            env_var: None,
        });
    }
    if let Some(raw) = env_lookup(env_name) {
        return Ok(ConfigField {
            value: parse_env(raw)?,
            source: ConfigSource::Env,
            env_var: Some(env_name.to_owned()),
        });
    }
    if file_present {
        return Ok(ConfigField {
            value: file_value,
            source: ConfigSource::File,
            env_var: None,
        });
    }
    Ok(ConfigField {
        value: default_value,
        source: ConfigSource::Default,
        env_var: None,
    })
}

fn parse_env_bool(name: &str, raw: &str) -> Result<bool, MicaError> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "true" | "1" => Ok(true),
        "false" | "0" => Ok(false),
        other => Err(MicaError::InvalidOperation(format!(
            "invalid {name}: {other}"
        ))),
    }
}

fn parse_env_ignore(raw: &str) -> Vec<String> {
    raw.split(',')
        .map(str::trim)
        .filter(|item| !item.is_empty())
        .map(str::to_owned)
        .collect()
}
