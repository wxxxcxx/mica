//! Detect which configuration keys are explicitly present in `.mica/config.toml`.

use std::fs;
use std::path::Path;

use crate::error::MicaError;

use super::readable_config_path;

/// Which keys are explicitly present in the config file on disk.
#[derive(Debug, Clone, Copy, Default)]
pub(super) struct FileKeys {
    pub(super) timezone: bool,
    pub(super) locale: bool,
    pub(super) frontmatter_format: bool,
    pub(super) ignore: bool,
    pub(super) tokenizer: bool,
    pub(super) search_aliases: bool,
    pub(super) search_tags: bool,
    pub(super) search_attachments: bool,
    pub(super) naming_template: bool,
    pub(super) attachments_directory: bool,
    pub(super) attachments_paste_image: bool,
    pub(super) inbox_directory: bool,
    pub(super) history_remote: bool,
    pub(super) history_auto_push: bool,
    pub(super) history_auto_commit: bool,
}

impl FileKeys {
    pub(super) fn load(vault_root: &Path) -> Result<Self, MicaError> {
        let path = readable_config_path(vault_root);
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
            timezone: has("timezone"),
            locale: has("locale"),
            frontmatter_format: has("frontmatter_format"),
            ignore: has("ignore"),
            tokenizer: has_nested("search", "tokenizer"),
            search_aliases: has_nested("search", "aliases"),
            search_tags: has_nested("search", "tags"),
            search_attachments: has_nested("search", "attachments"),
            naming_template: has_nested("naming", "template"),
            attachments_directory: has_nested("attachments", "directory")
                || has_nested("attachments", "dir"),
            attachments_paste_image: has_nested("attachments", "paste_image"),
            inbox_directory: has_nested("inbox", "directory"),
            history_remote: has_nested("history", "remote"),
            history_auto_push: has_nested("history", "auto_push"),
            history_auto_commit: has_nested("history", "auto_commit"),
        })
    }
}
