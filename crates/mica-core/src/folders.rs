//! Per-folder icon metadata stored under `.mica/folder-icons.toml`.

use std::collections::BTreeMap;
use std::fs;
use std::io::Write;

use serde::{Deserialize, Serialize};

use crate::error::MicaError;
use crate::store::VaultStore;

const ICONS_FILE: &str = ".mica/folder-icons.toml";

#[derive(Debug, Default, Serialize, Deserialize)]
struct IconsFile {
    #[serde(default)]
    icons: BTreeMap<String, String>,
}

/// One folder's stored icon.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FolderIconEntry {
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
}

/// Folder path paired with its optional icon, used by tree consumers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FolderInfo {
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
}

fn icons_path(store: &VaultStore) -> std::path::PathBuf {
    store.root().join(ICONS_FILE)
}

fn load_icons(store: &VaultStore) -> Result<BTreeMap<String, String>, MicaError> {
    let path = icons_path(store);
    match fs::read_to_string(&path) {
        Ok(raw) => {
            let parsed: IconsFile = toml::from_str(&raw).map_err(|err| MicaError::Config {
                path: path.clone(),
                message: format!("invalid folder icons state: {err}"),
            })?;
            Ok(parsed.icons)
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
        Err(source) => Err(MicaError::Io { path, source }),
    }
}

fn render_icons(icons: &BTreeMap<String, String>) -> String {
    let mut out = String::from("[icons]\n");
    for (path, icon) in icons {
        out.push_str(&format!("{} = {}\n", quote_key(path), quote_string(icon)));
    }
    out
}

fn quote_key(value: &str) -> String {
    format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
}

fn quote_string(value: &str) -> String {
    let mut out = String::from("\"");
    for ch in value.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            other => out.push(other),
        }
    }
    out.push('"');
    out
}

fn save_icons(store: &VaultStore, icons: &BTreeMap<String, String>) -> Result<(), MicaError> {
    let path = icons_path(store);
    let parent = path
        .parent()
        .ok_or_else(|| MicaError::InvalidOperation("invalid icons path".to_owned()))?;
    fs::create_dir_all(parent).map_err(|source| MicaError::Io {
        path: parent.to_path_buf(),
        source,
    })?;
    let rendered = render_icons(icons);
    let io_err = |source: std::io::Error| MicaError::Io {
        path: path.clone(),
        source,
    };
    let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(io_err)?;
    temp.write_all(rendered.as_bytes()).map_err(io_err)?;
    temp.flush().map_err(io_err)?;
    temp.persist(&path).map_err(|err| MicaError::Io {
        path: path.clone(),
        source: err.error,
    })?;
    Ok(())
}

/// List all stored folder icons keyed by normalized folder path.
pub fn list_folder_icons(store: &VaultStore) -> Result<BTreeMap<String, String>, MicaError> {
    load_icons(store)
}

/// List all vault folders with their optional icons.
pub fn list_folders_with_icons(store: &VaultStore) -> Result<Vec<FolderInfo>, MicaError> {
    let icons = load_icons(store)?;
    let folders = store.list_folders()?;
    Ok(folders
        .into_iter()
        .map(|path| {
            let icon = icons.get(&path).cloned();
            FolderInfo { path, icon }
        })
        .collect())
}

fn validate_folder_icon(icon: &str) -> Result<String, MicaError> {
    let trimmed = icon.trim();
    if trimmed.is_empty() {
        return Err(MicaError::InvalidOperation(
            "folder icon must not be empty".to_owned(),
        ));
    }
    if trimmed.chars().count() > 16 || trimmed.chars().any(|ch| ch.is_control()) {
        return Err(MicaError::InvalidOperation(
            "folder icon must be a short emoji or text value".to_owned(),
        ));
    }
    Ok(trimmed.to_owned())
}

/// Set or clear one folder's icon. Clearing with `None` removes the entry.
pub fn set_folder_icon(
    store: &VaultStore,
    raw_path: &str,
    icon: Option<&str>,
) -> Result<FolderIconEntry, MicaError> {
    let _lock = store.lock_writes()?;
    let (normalized, abs) = store.resolve_folder_path(raw_path)?;
    if !abs.is_dir() {
        return Err(MicaError::FolderNotFound(normalized));
    }
    let icon = match icon {
        Some(raw) if !raw.trim().is_empty() => Some(validate_folder_icon(raw)?),
        _ => None,
    };
    let mut icons = load_icons(store)?;
    match &icon {
        Some(value) => {
            icons.insert(normalized.clone(), value.clone());
        }
        None => {
            icons.remove(&normalized);
        }
    }
    save_icons(store, &icons)?;
    Ok(FolderIconEntry {
        path: normalized,
        icon,
    })
}

/// Update folder icon keys after a folder move or rename.
pub(crate) fn rename_folder_icons(
    store: &VaultStore,
    from: &str,
    to: &str,
) -> Result<(), MicaError> {
    let icons = load_icons(store)?;
    if icons.is_empty() {
        return Ok(());
    }
    let prefix = format!("{from}/");
    let mut changed = false;
    let mut next = BTreeMap::new();
    for (path, icon) in icons {
        if path == from {
            next.insert(to.to_owned(), icon);
            changed = true;
        } else if let Some(rest) = path.strip_prefix(&prefix) {
            next.insert(format!("{to}/{rest}"), icon);
            changed = true;
        } else {
            next.insert(path, icon);
        }
    }
    if changed {
        save_icons(store, &next)?;
    }
    Ok(())
}

/// Remove icon entries for a deleted/trashed folder and its descendants.
pub(crate) fn remove_folder_icons(store: &VaultStore, path: &str) -> Result<(), MicaError> {
    let mut icons = load_icons(store)?;
    if icons.is_empty() {
        return Ok(());
    }
    let prefix = format!("{path}/");
    let before = icons.len();
    icons.retain(|key, _| key != path && !key.starts_with(&prefix));
    if icons.len() != before {
        save_icons(store, &icons)?;
    }
    Ok(())
}
