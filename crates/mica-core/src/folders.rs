//! Per-folder icon metadata stored in `.mica/config.toml` under `[folders]`.

use std::collections::BTreeMap;
use std::fs;

use serde::{Deserialize, Serialize};

use crate::config::{VaultConfig, persist_folder_icons};
use crate::error::MicaError;
use crate::store::VaultStore;

const LEGACY_ICONS_FILE: &str = ".mica/folder-icons.toml";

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

fn load_icons(store: &VaultStore) -> Result<BTreeMap<String, String>, MicaError> {
    let legacy_path = crate::internal::internal_file_path(store.root(), LEGACY_ICONS_FILE)?;
    if !legacy_path.exists() {
        return Ok(VaultConfig::load(store.root())?.folders);
    }
    let _lock = store.lock_writes()?;
    let mut icons = VaultConfig::load(store.root())?.folders;
    match fs::read_to_string(&legacy_path) {
        Ok(raw) => {
            let parsed: IconsFile = toml::from_str(&raw).map_err(|err| MicaError::Config {
                path: legacy_path.clone(),
                message: format!("invalid folder icons state: {err}"),
            })?;
            let mut changed = false;
            for (path, icon) in parsed.icons {
                if let std::collections::btree_map::Entry::Vacant(entry) = icons.entry(path) {
                    entry.insert(icon);
                    changed = true;
                }
            }
            if changed {
                persist_folder_icons(store.root(), &icons)?;
            }
            fs::remove_file(&legacy_path).map_err(|source| MicaError::Io {
                path: legacy_path,
                source,
            })?;
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(source) => {
            return Err(MicaError::Io {
                path: legacy_path,
                source,
            });
        }
    }
    Ok(icons)
}

fn save_icons(store: &VaultStore, icons: &BTreeMap<String, String>) -> Result<(), MicaError> {
    persist_folder_icons(store.root(), icons)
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
