//! Vault configuration (`.mica.toml`): schema, defaults, validation and load/save.

mod diff;
mod resolved;

use std::fs;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::MicaError;
use crate::model::FrontmatterFormat;

pub use diff::apply_config_patch;
pub use resolved::{
    AttachmentsConfigPatch, ConfigField, ConfigOverrides, ConfigSource, HistoryConfigPatch,
    NamingConfigPatch, ResolvedAttachmentsConfig, ResolvedHistoryConfig, ResolvedNamingConfig,
    ResolvedSearchConfig, ResolvedTemplatesConfig, ResolvedVaultConfig, SearchConfigPatch,
    TemplatesConfigPatch, VaultConfigPatch, resolve_vault_config, resolve_vault_config_from_env,
};

/// Name of the vault configuration file at the vault root.
pub const CONFIG_FILE_NAME: &str = ".mica.toml";

/// Relative path of the local serve-auth file inside a vault.
pub const LOCAL_AUTH_FILE: &str = ".mica/auth.toml";

/// Single-user credentials stored in `<vault_root>/.mica/auth.toml`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct LocalAuthFile {
    pub username: Option<String>,
    pub nickname: Option<String>,
    pub password: Option<String>,
    pub token: Option<String>,
}

/// Top-level shape of `.mica/auth.toml`: an optional `[auth]` table.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct LocalAuthFileDocument {
    auth: LocalAuthFile,
}

/// Load `<vault_root>/.mica/auth.toml`, returning defaults when the file is absent.
pub fn load_local_auth_toml(vault_root: &Path) -> Result<LocalAuthFile, MicaError> {
    let path = vault_root.join(LOCAL_AUTH_FILE);
    let raw = match fs::read_to_string(&path) {
        Ok(raw) => raw,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Ok(LocalAuthFile::default());
        }
        Err(source) => return Err(MicaError::Io { path, source }),
    };
    let document: LocalAuthFileDocument =
        toml::from_str(&raw).map_err(|err| MicaError::Config {
            path: path.clone(),
            message: err.to_string(),
        })?;
    Ok(document.auth)
}

/// Search tokenizer strategy for note search.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TokenizerKind {
    #[default]
    CjkBigram,
    Trigram,
    Unicode61,
}

impl TokenizerKind {
    /// Stable lowercase name used in config files and index metadata.
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::CjkBigram => "cjk_bigram",
            Self::Trigram => "trigram",
            Self::Unicode61 => "unicode61",
        }
    }

    /// Parse a tokenizer name case-insensitively, trimming surrounding whitespace.
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "cjk_bigram" => Some(Self::CjkBigram),
            "trigram" => Some(Self::Trigram),
            "unicode61" => Some(Self::Unicode61),
            _ => None,
        }
    }
}

/// Search-related configuration.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct SearchConfig {
    pub tokenizer: TokenizerKind,
}

/// Note naming configuration.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct NamingConfig {
    pub template: String,
}

impl Default for NamingConfig {
    fn default() -> Self {
        Self {
            template: "{{slug}}".to_owned(),
        }
    }
}

/// Attachment storage settings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct AttachmentsConfig {
    /// Relative directory inside the vault for managed attachments.
    pub dir: String,
}

impl Default for AttachmentsConfig {
    fn default() -> Self {
        Self {
            dir: "assets/".to_owned(),
        }
    }
}

/// Template storage settings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct TemplatesConfig {
    /// Relative directory inside the vault for note templates.
    pub dir: String,
}

impl Default for TemplatesConfig {
    fn default() -> Self {
        Self {
            dir: "templates".to_owned(),
        }
    }
}

impl TemplatesConfig {
    /// Normalized vault-relative templates directory without leading/trailing slashes.
    pub fn normalized_dir(&self) -> String {
        normalize_relative_dir(&self.dir)
    }
}

/// Version history settings backed by system `git`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct HistoryConfig {
    pub remote: Option<String>,
    pub auto_push: bool,
}

/// Vault-wide configuration persisted in `.mica.toml`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct VaultConfig {
    #[serde(with = "frontmatter_format_serde")]
    pub frontmatter_format: FrontmatterFormat,
    pub ignore: Vec<String>,
    pub search: SearchConfig,
    pub naming: NamingConfig,
    pub attachments: AttachmentsConfig,
    pub templates: TemplatesConfig,
    pub history: HistoryConfig,
}

impl Default for VaultConfig {
    fn default() -> Self {
        Self {
            frontmatter_format: FrontmatterFormat::Yaml,
            ignore: Vec::new(),
            search: SearchConfig::default(),
            naming: NamingConfig::default(),
            attachments: AttachmentsConfig::default(),
            templates: TemplatesConfig::default(),
            history: HistoryConfig::default(),
        }
    }
}

impl VaultConfig {
    /// Load configuration from `<vault_root>/.mica.toml`, or defaults if absent.
    pub fn load(vault_root: &Path) -> Result<Self, MicaError> {
        let path = vault_root.join(CONFIG_FILE_NAME);
        let raw = match fs::read_to_string(&path) {
            Ok(raw) => raw,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Self::default()),
            Err(source) => return Err(MicaError::Io { path, source }),
        };
        toml::from_str(&raw).map_err(|err| MicaError::Config {
            path: path.clone(),
            message: err.to_string(),
        })
    }

    /// Serialize configuration as pretty TOML to `<vault_root>/.mica.toml`.
    pub fn save(&self, vault_root: &Path) -> Result<PathBuf, MicaError> {
        let path = vault_root.join(CONFIG_FILE_NAME);
        let rendered = toml::to_string_pretty(self).map_err(|err| MicaError::Config {
            path: path.clone(),
            message: err.to_string(),
        })?;
        fs::write(&path, rendered).map_err(|source| MicaError::Io {
            path: path.clone(),
            source,
        })?;
        Ok(path)
    }

    /// Validate naming, attachments and ignore glob settings against the vault root.
    pub fn validate(&self, vault_root: &Path) -> Result<(), MicaError> {
        if self.naming.template.trim().is_empty() {
            return Err(MicaError::InvalidOperation(
                "naming.template must not be empty".to_owned(),
            ));
        }
        validate_attachments_dir(&self.attachments.dir)?;
        validate_templates_dir(&self.templates.dir)?;
        validate_ignore_globs(vault_root, &self.ignore)
    }
}

/// Normalize a validated vault-relative directory path to `a/b` form.
pub(crate) fn normalize_relative_dir(dir: &str) -> String {
    dir.trim()
        .replace('\\', "/")
        .split('/')
        .filter(|segment| !segment.is_empty() && *segment != ".")
        .collect::<Vec<_>>()
        .join("/")
}

fn validate_relative_dir(name: &str, dir: &str) -> Result<(), MicaError> {
    let trimmed = dir.trim();
    if trimmed.is_empty() {
        return Err(MicaError::InvalidOperation(format!(
            "{name} must not be empty"
        )));
    }
    let path = Path::new(trimmed);
    if path.is_absolute() {
        return Err(MicaError::InvalidOperation(format!(
            "{name} must be relative: {dir}"
        )));
    }
    let mut first_segment: Option<String> = None;
    for component in path.components() {
        match component {
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(MicaError::InvalidOperation(format!(
                    "{name} must stay inside the vault: {dir}"
                )));
            }
            Component::Normal(segment) => {
                if first_segment.is_none() {
                    first_segment = Some(segment.to_string_lossy().into_owned());
                }
            }
            Component::CurDir => {}
        }
    }
    if matches!(first_segment.as_deref(), Some(".mica" | ".git")) {
        return Err(MicaError::InvalidOperation(format!(
            "{name} must not target an internal directory: {dir}"
        )));
    }
    Ok(())
}

/// Validate an attachments directory: relative, non-empty and outside internal dirs.
pub fn validate_attachments_dir(dir: &str) -> Result<(), MicaError> {
    validate_relative_dir("attachments.dir", dir)
}

/// Validate a templates directory: relative, non-empty and outside internal dirs.
pub fn validate_templates_dir(dir: &str) -> Result<(), MicaError> {
    validate_relative_dir("templates.dir", dir)
}

/// Validate every configured ignore pattern using gitignore glob semantics.
fn validate_ignore_globs(vault_root: &Path, patterns: &[String]) -> Result<(), MicaError> {
    let mut builder = ignore::overrides::OverrideBuilder::new(vault_root);
    for pattern in patterns {
        builder.add(pattern).map_err(|err| {
            MicaError::InvalidOperation(format!("invalid ignore pattern '{pattern}': {err}"))
        })?;
    }
    builder
        .build()
        .map_err(|err| MicaError::InvalidOperation(format!("invalid ignore patterns: {err}")))?;
    Ok(())
}

/// Lowercase name of a [`FrontmatterFormat`] as stored in TOML and JSON.
pub(crate) fn frontmatter_format_str(format: FrontmatterFormat) -> &'static str {
    match format {
        FrontmatterFormat::None => "none",
        FrontmatterFormat::Yaml => "yaml",
        FrontmatterFormat::Toml => "toml",
        FrontmatterFormat::Json => "json",
    }
}

/// Parse a lowercase frontmatter format name.
pub(crate) fn parse_frontmatter_format(raw: &str) -> Option<FrontmatterFormat> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "none" => Some(FrontmatterFormat::None),
        "yaml" => Some(FrontmatterFormat::Yaml),
        "toml" => Some(FrontmatterFormat::Toml),
        "json" => Some(FrontmatterFormat::Json),
        _ => None,
    }
}

/// Lowercase string serde for [`FrontmatterFormat`] without altering the model type.
mod frontmatter_format_serde {
    use serde::{Deserialize, Deserializer, Serializer};

    use crate::model::FrontmatterFormat;

    pub fn serialize<S: Serializer>(
        value: &FrontmatterFormat,
        serializer: S,
    ) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(super::frontmatter_format_str(*value))
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(
        deserializer: D,
    ) -> Result<FrontmatterFormat, D::Error> {
        let raw = String::deserialize(deserializer)?;
        match raw.as_str() {
            "none" => Ok(FrontmatterFormat::None),
            "yaml" => Ok(FrontmatterFormat::Yaml),
            "toml" => Ok(FrontmatterFormat::Toml),
            "json" => Ok(FrontmatterFormat::Json),
            other => Err(serde::de::Error::custom(format!(
                "unknown frontmatter_format: {other}"
            ))),
        }
    }
}
