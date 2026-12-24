//! Vault configuration (`.mica.toml`): schema, defaults and load/save.

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::MicaError;
use crate::model::FrontmatterFormat;

/// Name of the vault configuration file at the vault root.
pub const CONFIG_FILE_NAME: &str = ".mica.toml";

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

/// Vault-wide configuration persisted in `.mica.toml`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct VaultConfig {
    #[serde(with = "frontmatter_format_serde")]
    pub frontmatter_format: FrontmatterFormat,
    pub ignore: Vec<String>,
    pub search: SearchConfig,
    pub naming: NamingConfig,
}

impl Default for VaultConfig {
    fn default() -> Self {
        Self {
            frontmatter_format: FrontmatterFormat::Yaml,
            ignore: Vec::new(),
            search: SearchConfig::default(),
            naming: NamingConfig::default(),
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
}

/// Lowercase string serde for [`FrontmatterFormat`] without altering the model type.
mod frontmatter_format_serde {
    use serde::{Deserialize, Deserializer, Serializer};

    use crate::model::FrontmatterFormat;

    pub fn serialize<S: Serializer>(
        value: &FrontmatterFormat,
        serializer: S,
    ) -> Result<S::Ok, S::Error> {
        let raw = match value {
            FrontmatterFormat::None => "none",
            FrontmatterFormat::Yaml => "yaml",
            FrontmatterFormat::Toml => "toml",
            FrontmatterFormat::Json => "json",
        };
        serializer.serialize_str(raw)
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
