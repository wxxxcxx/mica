//! Vault configuration (`.mica/config.toml`): schema, defaults, validation, load/save
//! and legacy-layout migration (see `migration`).

mod diff;
mod dirs;
mod file_keys;
mod migration;
mod patch;
mod remote;
mod remote_policy;
mod resolved;

use std::collections::BTreeMap;
use std::fmt;
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::MicaError;
use crate::model::FrontmatterFormat;

pub use diff::apply_config_patch;
pub(crate) use diff::{persist_config_rendered, plan_config_patch};
pub(crate) use dirs::{validate_special_dir_layout, validate_special_dir_symlinks};
pub use migration::{LayoutMigrationReport, migrate_legacy_vault_layout};
pub use patch::{
    AttachmentsConfigPatch, HistoryConfigPatch, InboxConfigPatch, NamingConfigPatch,
    SearchConfigPatch, TemplatesConfigPatch, VaultConfigPatch,
};
pub(crate) use remote::{
    mask_history_remote, mask_sensitive_text, validate_history_remote_credentials,
};
pub use resolved::{
    ConfigField, ConfigOverrides, ConfigSource, ResolvedAttachmentsConfig, ResolvedHistoryConfig,
    ResolvedInboxConfig, ResolvedNamingConfig, ResolvedSearchConfig, ResolvedTemplatesConfig,
    ResolvedVaultConfig, resolve_vault_config, resolve_vault_config_from_env,
};

/// Vault-relative path of the configuration file (inside `.mica/`).
pub const CONFIG_FILE_NAME: &str = ".mica/config.toml";
/// Legacy configuration file at the vault root, migrated on open.
pub const LEGACY_CONFIG_FILE_NAME: &str = ".mica.toml";
/// Where a legacy config file is parked when both old and new exist.
pub const LEGACY_CONFIG_BACKUP_NAME: &str = ".mica/legacy-config.toml";
/// Fixed vault-relative templates directory (inside `.mica/`, never indexed).
pub const TEMPLATES_DIRECTORY: &str = ".mica/templates";
/// Default inbox directory name (visible, configurable).
pub const DEFAULT_INBOX_DIRECTORY: &str = "Inbox";
/// Default attachments directory name (visible, configurable).
pub const DEFAULT_ATTACHMENTS_DIRECTORY: &str = "Assets";
/// Legacy (pre-migration) directory names at the vault root.
pub const LEGACY_INBOX_DIRECTORY: &str = "inbox";
pub const LEGACY_ATTACHMENTS_DIRECTORY: &str = "assets";
pub const LEGACY_TEMPLATES_DIRECTORY: &str = "templates";

/// Absolute path of the current config file for `vault_root`.
pub fn config_file_path(vault_root: &Path) -> PathBuf {
    vault_root.join(CONFIG_FILE_NAME)
}

/// Config file to read: `.mica/config.toml` if present, else the legacy
/// `.mica.toml` (read-only fallback; migration moves it on vault open).
pub(crate) fn readable_config_path(vault_root: &Path) -> PathBuf {
    let current = config_file_path(vault_root);
    if current.exists() {
        return current;
    }
    let legacy = vault_root.join(LEGACY_CONFIG_FILE_NAME);
    if legacy.exists() { legacy } else { current }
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
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct SearchConfig {
    pub tokenizer: TokenizerKind,
    pub aliases: bool,
    pub tags: bool,
    pub attachments: bool,
}

impl Default for SearchConfig {
    fn default() -> Self {
        Self {
            tokenizer: TokenizerKind::default(),
            aliases: true,
            tags: true,
            attachments: false,
        }
    }
}

/// Note naming configuration.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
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
#[serde(default, deny_unknown_fields)]
pub struct AttachmentsConfig {
    /// Relative directory inside the vault for managed attachments.
    /// Legacy key `dir` is still accepted on read; writes use `directory`.
    #[serde(alias = "dir")]
    pub directory: String,
    /// Whether unnamed pasted images are auto-saved with timestamp names.
    pub paste_image: bool,
}

impl Default for AttachmentsConfig {
    fn default() -> Self {
        Self {
            directory: DEFAULT_ATTACHMENTS_DIRECTORY.to_owned(),
            paste_image: true,
        }
    }
}

impl AttachmentsConfig {
    /// Normalized vault-relative attachments directory without trailing slashes.
    pub fn normalized_directory(&self) -> String {
        normalize_relative_dir(&self.directory)
    }
}

/// Template storage settings. Templates always live in `.mica/templates`
/// (hidden and never indexed); this struct only parses the legacy
/// `[templates] directory`/`dir` key so migration knows where old templates
/// are. It is never written back.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct TemplatesConfig {
    /// Legacy templates directory from an old config file, if any.
    #[serde(alias = "dir", skip_serializing)]
    pub directory: String,
}

impl Default for TemplatesConfig {
    fn default() -> Self {
        Self {
            directory: TEMPLATES_DIRECTORY.to_owned(),
        }
    }
}

impl TemplatesConfig {
    /// The fixed templates directory (`.mica/templates`).
    pub fn normalized_directory(&self) -> String {
        TEMPLATES_DIRECTORY.to_owned()
    }
}

/// Inbox storage settings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct InboxConfig {
    /// Relative directory inside the vault for inbox captures.
    pub directory: String,
}

impl Default for InboxConfig {
    fn default() -> Self {
        Self {
            directory: DEFAULT_INBOX_DIRECTORY.to_owned(),
        }
    }
}

impl InboxConfig {
    /// Normalized vault-relative inbox directory without trailing slashes.
    pub fn normalized_directory(&self) -> String {
        normalize_relative_dir(&self.directory)
    }
}

/// Version history settings backed by system `git`.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct HistoryConfig {
    pub remote: Option<String>,
    pub auto_push: bool,
    /// Whether the serve daemon automatically records versions after edits.
    pub auto_commit: bool,
}

impl Default for HistoryConfig {
    fn default() -> Self {
        Self {
            remote: None,
            auto_push: false,
            auto_commit: true,
        }
    }
}

impl fmt::Debug for HistoryConfig {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let remote = self.remote.as_deref().map(mask_history_remote);
        formatter
            .debug_struct("HistoryConfig")
            .field("remote", &remote)
            .field("auto_push", &self.auto_push)
            .field("auto_commit", &self.auto_commit)
            .finish()
    }
}

/// Vault-wide configuration persisted in `.mica/config.toml`.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct VaultConfig {
    /// Vault time zone (IANA name) used for template dates, inbox naming and grouping.
    pub timezone: String,
    /// Vault language used for localized template text such as weekdays.
    pub locale: String,
    #[serde(with = "frontmatter_format_serde")]
    pub frontmatter_format: FrontmatterFormat,
    pub ignore: Vec<String>,
    pub search: SearchConfig,
    pub naming: NamingConfig,
    pub attachments: AttachmentsConfig,
    /// Legacy-only; templates are fixed at `.mica/templates` and this
    /// section is dropped on the next config write.
    #[serde(default, skip_serializing)]
    pub templates: TemplatesConfig,
    pub inbox: InboxConfig,
    pub history: HistoryConfig,
    /// Folder path -> icon mapping stored under `[folders]` in the config.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub folders: BTreeMap<String, String>,
    /// Why auto-push was blocked by the vault-file trust gate (never persisted).
    #[serde(skip)]
    pub history_auto_push_blocked_reason: Option<String>,
}

impl Default for VaultConfig {
    fn default() -> Self {
        Self {
            timezone: "Asia/Shanghai".to_owned(),
            locale: "zh-CN".to_owned(),
            frontmatter_format: FrontmatterFormat::Yaml,
            ignore: Vec::new(),
            search: SearchConfig::default(),
            naming: NamingConfig::default(),
            attachments: AttachmentsConfig::default(),
            templates: TemplatesConfig::default(),
            inbox: InboxConfig::default(),
            history: HistoryConfig::default(),
            folders: BTreeMap::new(),
            history_auto_push_blocked_reason: None,
        }
    }
}

impl fmt::Debug for VaultConfig {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("VaultConfig")
            .field("timezone", &self.timezone)
            .field("locale", &self.locale)
            .field("frontmatter_format", &self.frontmatter_format)
            .field("ignore", &self.ignore)
            .field("search", &self.search)
            .field("naming", &self.naming)
            .field("attachments", &self.attachments)
            .field("templates", &self.templates)
            .field("inbox", &self.inbox)
            .field("history", &self.history)
            .field("folders", &self.folders)
            .finish()
    }
}

impl VaultConfig {
    /// Load configuration from `.mica/config.toml` (falling back to a legacy
    /// `.mica.toml` that migration has not moved yet), or defaults if absent.
    /// This is a pure read; `resolve_vault_config` performs migration.
    pub fn load(vault_root: &Path) -> Result<Self, MicaError> {
        let path = readable_config_path(vault_root);
        let raw = match fs::read_to_string(&path) {
            Ok(raw) => raw,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Self::default()),
            Err(source) => return Err(MicaError::Io { path, source }),
        };
        let config: Self = toml::from_str(&raw).map_err(|err| MicaError::Config {
            path: path.clone(),
            message: err.to_string(),
        })?;
        if let Some(remote) = &config.history.remote {
            validate_history_remote_credentials(remote)?;
        }
        Ok(config)
    }

    /// Serialize configuration as pretty TOML to `.mica/config.toml`.
    pub fn save(&self, vault_root: &Path) -> Result<PathBuf, MicaError> {
        if let Some(remote) = &self.history.remote {
            validate_history_remote_credentials(remote)?;
        }
        let _lock = crate::store::lock_vault_root(vault_root)?;
        let path = config_file_path(vault_root);
        let rendered = toml::to_string_pretty(self).map_err(|err| MicaError::Config {
            path: path.clone(),
            message: err.to_string(),
        })?;
        write_config_atomically(vault_root, &path, &rendered)?;
        park_legacy_config_file(vault_root);
        let _ = crate::history::notify_vault_write(vault_root);
        Ok(path)
    }

    /// Validate naming, attachments and ignore glob settings against the vault root.
    pub fn validate(&self, vault_root: &Path) -> Result<(), MicaError> {
        crate::timezone::validate_timezone(&self.timezone)?;
        crate::timezone::parse_vault_locale(&self.locale)?;
        if let Some(remote) = &self.history.remote {
            validate_history_remote_credentials(remote)?;
        }
        if self.naming.template.trim().is_empty() {
            return Err(MicaError::InvalidOperation(
                "naming.template must not be empty".to_owned(),
            ));
        }
        validate_special_dir_layout(
            vault_root,
            &self.inbox.directory,
            &self.attachments.directory,
        )?;
        validate_special_dir_symlinks(
            vault_root,
            &self.inbox.directory,
            &self.attachments.directory,
        )?;
        validate_ignore_globs(vault_root, &self.ignore)
    }
}

/// Replace the `[folders]` icon table in `.mica/config.toml` without touching other keys.
pub(crate) fn persist_folder_icons(
    vault_root: &Path,
    icons: &BTreeMap<String, String>,
) -> Result<(), MicaError> {
    let _lock = crate::store::lock_vault_root(vault_root)?;
    let path = config_file_path(vault_root);
    let read_path = readable_config_path(vault_root);
    let mut doc = match fs::read_to_string(&read_path) {
        Ok(raw) => raw
            .parse::<toml_edit::DocumentMut>()
            .map_err(|err| MicaError::Config {
                path: path.clone(),
                message: err.to_string(),
            })?,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => toml_edit::DocumentMut::new(),
        Err(source) => return Err(MicaError::Io { path, source }),
    };
    let root = doc.as_table_mut();
    if icons.is_empty() {
        root.remove("folders");
    } else {
        let mut table = toml_edit::Table::new();
        for (folder, icon) in icons {
            table[folder.as_str()] = toml_edit::value(icon.as_str());
        }
        root["folders"] = toml_edit::Item::Table(table);
    }
    let rendered = doc.to_string();
    if rendered.trim().is_empty() {
        let result = match fs::remove_file(&path) {
            Ok(()) => Ok(()),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(source) => Err(MicaError::Io { path, source }),
        };
        if result.is_ok() {
            park_legacy_config_file(vault_root);
            let _ = crate::history::notify_vault_write(vault_root);
        }
        return result;
    }
    write_config_atomically(vault_root, &path, &rendered)?;
    park_legacy_config_file(vault_root);
    let _ = crate::history::notify_vault_write(vault_root);
    Ok(())
}

/// Write rendered config to `.mica/config.toml` atomically (creating `.mica/`).
pub(crate) fn write_config_atomically(
    vault_root: &Path,
    path: &Path,
    rendered: &str,
) -> Result<(), MicaError> {
    let parent = path.parent().unwrap_or(vault_root);
    fs::create_dir_all(parent).map_err(|source| MicaError::Io {
        path: parent.to_path_buf(),
        source,
    })?;
    let io_err = |source: std::io::Error| MicaError::Io {
        path: path.to_path_buf(),
        source,
    };
    let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(io_err)?;
    temp.write_all(rendered.as_bytes()).map_err(io_err)?;
    temp.as_file().sync_all().map_err(io_err)?;
    temp.persist(path).map_err(|err| MicaError::Io {
        path: path.to_path_buf(),
        source: err.error,
    })?;
    if let Ok(dir) = fs::File::open(parent) {
        let _ = dir.sync_all();
    }
    Ok(())
}

/// After writing `.mica/config.toml`, move a stale legacy `.mica.toml` aside
/// to `.mica/legacy-config.toml` so the vault root stays clean and the stale
/// file can never shadow the new one. Never overwrites: if the backup name
/// is taken (or the rename fails) the legacy file is left in place, where it
/// is ignored because the new config takes precedence.
pub(crate) fn park_legacy_config_file(vault_root: &Path) {
    let legacy = vault_root.join(LEGACY_CONFIG_FILE_NAME);
    if !legacy.exists() || !config_file_path(vault_root).exists() {
        return;
    }
    let backup = vault_root.join(LEGACY_CONFIG_BACKUP_NAME);
    if backup.exists() {
        return;
    }
    if let Some(parent) = backup.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let _ = fs::rename(&legacy, &backup);
}

/// Validate and normalize a vault-relative directory path to `a/b` form.
///
/// Rejects empty/`.` values, absolute paths, backslashes, `..` or hidden
/// segments (including `.mica`/`.git`) and any path that would escape the vault.
pub(crate) fn validate_and_normalize_relative_dir(
    name: &str,
    dir: &str,
) -> Result<String, MicaError> {
    let trimmed = dir.trim();
    if trimmed.is_empty() || trimmed == "." {
        return Err(MicaError::InvalidOperation(format!(
            "{name} must not be empty or '.': {dir}"
        )));
    }
    if trimmed.contains('\\') {
        return Err(MicaError::InvalidOperation(format!(
            "{name} must not contain backslashes: {dir}"
        )));
    }
    if trimmed.starts_with('/') || Path::new(trimmed).is_absolute() {
        return Err(MicaError::InvalidOperation(format!(
            "{name} must be relative: {dir}"
        )));
    }
    let stripped = trimmed.trim_end_matches('/');
    if stripped.is_empty() {
        return Err(MicaError::InvalidOperation(format!(
            "{name} must not be empty: {dir}"
        )));
    }
    let mut segments = Vec::new();
    for segment in stripped.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." || segment.starts_with('.') {
            return Err(MicaError::InvalidOperation(format!(
                "{name} must stay inside the vault without hidden or '.'/'..' segments: {dir}"
            )));
        }
        segments.push(segment);
    }
    let normalized = segments.join("/");
    let path = Path::new(&normalized);
    if normalized.is_empty()
        || path.is_absolute()
        || path
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err(MicaError::InvalidOperation(format!(
            "{name} must be a non-empty relative path inside the vault: {dir}"
        )));
    }
    Ok(normalized)
}

/// Normalize a validated vault-relative directory path to `a/b` form.
pub(crate) fn normalize_relative_dir(dir: &str) -> String {
    validate_and_normalize_relative_dir("directory", dir).unwrap_or_default()
}

/// Validate an attachments directory: relative, non-empty and outside internal dirs.
pub fn validate_attachments_directory(directory: &str) -> Result<(), MicaError> {
    validate_and_normalize_relative_dir("attachments.directory", directory).map(|_| ())
}

/// Validate an inbox directory: relative, non-empty and outside internal dirs.
pub fn validate_inbox_directory(directory: &str) -> Result<(), MicaError> {
    validate_and_normalize_relative_dir("inbox.directory", directory).map(|_| ())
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
