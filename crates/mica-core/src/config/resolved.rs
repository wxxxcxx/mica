//! Config precedence (`cli > env > file > default`) and shared resolved-config DTOs.

use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::MicaError;

use super::{
    AttachmentsConfig, CONFIG_FILE_NAME, HistoryConfig, NamingConfig, SearchConfig,
    TemplatesConfig, TokenizerKind, VaultConfig, parse_frontmatter_format,
    validate_attachments_dir, validate_templates_dir,
};

const ENV_FRONTMATTER_FORMAT: &str = "MICA_FRONTMATTER_FORMAT";
const ENV_IGNORE: &str = "MICA_IGNORE";
const ENV_SEARCH_TOKENIZER: &str = "MICA_SEARCH_TOKENIZER";
const ENV_SEARCH_ALIASES: &str = "MICA_SEARCH_ALIASES";
const ENV_SEARCH_TAGS: &str = "MICA_SEARCH_TAGS";
const ENV_SEARCH_ATTACHMENTS: &str = "MICA_SEARCH_ATTACHMENTS";
const ENV_NAMING_TEMPLATE: &str = "MICA_NAMING_TEMPLATE";
const ENV_ATTACHMENTS_DIR: &str = "MICA_ATTACHMENTS_DIR";
const ENV_ATTACHMENTS_PASTE_IMAGE: &str = "MICA_ATTACHMENTS_PASTE_IMAGE";
const ENV_TEMPLATES_DIR: &str = "MICA_TEMPLATES_DIR";
const ENV_HISTORY_REMOTE: &str = "MICA_HISTORY_REMOTE";
const ENV_HISTORY_AUTO_PUSH: &str = "MICA_HISTORY_AUTO_PUSH";
const ENV_HISTORY_AUTO_COMMIT: &str = "MICA_HISTORY_AUTO_COMMIT";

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
    pub dir: ConfigField<String>,
    pub paste_image: ConfigField<bool>,
}

/// Resolved template settings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResolvedTemplatesConfig {
    pub dir: ConfigField<String>,
}

/// Resolved version history settings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResolvedHistoryConfig {
    pub remote: ConfigField<Option<String>>,
    pub auto_push: ConfigField<bool>,
    pub auto_commit: ConfigField<bool>,
}

/// Effective vault configuration with per-field origin metadata.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResolvedVaultConfig {
    pub frontmatter_format: ConfigField<String>,
    pub ignore: ConfigField<Vec<String>>,
    pub search: ResolvedSearchConfig,
    pub naming: ResolvedNamingConfig,
    pub attachments: ResolvedAttachmentsConfig,
    pub templates: ResolvedTemplatesConfig,
    pub history: ResolvedHistoryConfig,
}

/// Highest-priority programmatic overrides (typically CLI flags).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ConfigOverrides {
    pub frontmatter_format: Option<crate::model::FrontmatterFormat>,
    pub ignore: Option<Vec<String>>,
    pub search_tokenizer: Option<TokenizerKind>,
    pub naming_template: Option<String>,
    pub attachments_dir: Option<String>,
    pub templates_dir: Option<String>,
}

/// Partial config update accepted by `PUT /api/config`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VaultConfigPatch {
    pub frontmatter_format: Option<String>,
    pub ignore: Option<Vec<String>>,
    pub search: Option<SearchConfigPatch>,
    pub naming: Option<NamingConfigPatch>,
    pub attachments: Option<AttachmentsConfigPatch>,
    pub templates: Option<TemplatesConfigPatch>,
    pub history: Option<HistoryConfigPatch>,
}

/// Partial `[search]` patch.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SearchConfigPatch {
    pub tokenizer: Option<TokenizerKind>,
    pub aliases: Option<bool>,
    pub tags: Option<bool>,
    pub attachments: Option<bool>,
}

/// Partial `[naming]` patch.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NamingConfigPatch {
    pub template: Option<String>,
}

/// Partial `[attachments]` patch.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AttachmentsConfigPatch {
    pub dir: Option<String>,
    pub paste_image: Option<bool>,
}

/// Partial `[templates]` patch.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TemplatesConfigPatch {
    pub dir: Option<String>,
}

/// Partial `[history]` patch.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HistoryConfigPatch {
    pub remote: Option<String>,
    pub auto_push: Option<bool>,
    pub auto_commit: Option<bool>,
}

/// Which keys are explicitly present in `.mica.toml` on disk.
#[derive(Debug, Clone, Copy, Default)]
struct FileKeys {
    frontmatter_format: bool,
    ignore: bool,
    tokenizer: bool,
    search_aliases: bool,
    search_tags: bool,
    search_attachments: bool,
    naming_template: bool,
    attachments_dir: bool,
    attachments_paste_image: bool,
    templates_dir: bool,
    history_remote: bool,
    history_auto_push: bool,
    history_auto_commit: bool,
}

impl FileKeys {
    fn load(vault_root: &Path) -> Result<Self, MicaError> {
        let path = vault_root.join(CONFIG_FILE_NAME);
        let raw = match fs::read_to_string(&path) {
            Ok(raw) => raw,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Self::default()),
            Err(source) => return Err(MicaError::Io { path, source }),
        };
        let value: toml::Value = toml::from_str(&raw).map_err(|err| MicaError::Config {
            path: path.clone(),
            message: err.to_string(),
        })?;
        let table = value.as_table();
        let has = |key: &str| table.is_some_and(|t| t.contains_key(key));
        let has_nested = |section: &str, key: &str| {
            table
                .and_then(|t| t.get(section))
                .and_then(toml::Value::as_table)
                .is_some_and(|t| t.contains_key(key))
        };
        Ok(Self {
            frontmatter_format: has("frontmatter_format"),
            ignore: has("ignore"),
            tokenizer: has_nested("search", "tokenizer"),
            search_aliases: has_nested("search", "aliases"),
            search_tags: has_nested("search", "tags"),
            search_attachments: has_nested("search", "attachments"),
            naming_template: has_nested("naming", "template"),
            attachments_dir: has_nested("attachments", "dir"),
            attachments_paste_image: has_nested("attachments", "paste_image"),
            templates_dir: has_nested("templates", "dir"),
            history_remote: has_nested("history", "remote"),
            history_auto_push: has_nested("history", "auto_push"),
            history_auto_commit: has_nested("history", "auto_commit"),
        })
    }
}

/// Resolve the effective config from disk plus injected env lookup.
pub fn resolve_vault_config(
    vault_root: &Path,
    cli: &ConfigOverrides,
    env_lookup: impl Fn(&str) -> Option<String>,
) -> Result<(VaultConfig, ResolvedVaultConfig), MicaError> {
    let file = VaultConfig::load(vault_root)?;
    let keys = FileKeys::load(vault_root)?;
    let defaults = VaultConfig::default();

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
    let attachments_dir = resolve_field(
        cli.attachments_dir.clone(),
        ENV_ATTACHMENTS_DIR,
        &env_lookup,
        |raw| {
            let trimmed = raw.trim().to_owned();
            validate_attachments_dir(&trimmed)?;
            Ok(trimmed)
        },
        file.attachments.dir.clone(),
        keys.attachments_dir,
        defaults.attachments.dir.clone(),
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

    let templates_dir = resolve_field(
        cli.templates_dir.clone(),
        ENV_TEMPLATES_DIR,
        &env_lookup,
        |raw| {
            let trimmed = raw.trim().to_owned();
            validate_templates_dir(&trimmed)?;
            Ok(trimmed)
        },
        file.templates.dir.clone(),
        keys.templates_dir,
        defaults.templates.dir.clone(),
    )?;

    let history_remote = resolve_field(
        None,
        ENV_HISTORY_REMOTE,
        &env_lookup,
        |raw| {
            let trimmed = raw.trim();
            Ok((!trimmed.is_empty()).then(|| trimmed.to_owned()))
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

    let config = VaultConfig {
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
            dir: attachments_dir.value.clone(),
            paste_image: attachments_paste_image.value,
        },
        templates: TemplatesConfig {
            dir: templates_dir.value.clone(),
        },
        history: HistoryConfig {
            remote: history_remote.value.clone(),
            auto_push: history_auto_push.value,
            auto_commit: history_auto_commit.value,
        },
    };
    config.validate(vault_root)?;
    let resolved = ResolvedVaultConfig {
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
            dir: attachments_dir,
            paste_image: attachments_paste_image,
        },
        templates: ResolvedTemplatesConfig { dir: templates_dir },
        history: ResolvedHistoryConfig {
            remote: history_remote,
            auto_push: history_auto_push,
            auto_commit: history_auto_commit,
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
