//! Template usage counters persisted under `.mica/` (never in template files).

use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::MicaError;
use crate::store::VaultStore;

const USAGE_FILE: &str = ".mica/template_usage.json";

#[derive(Debug, Default, Serialize, Deserialize)]
struct UsageState {
    #[serde(default)]
    counts: BTreeMap<String, u64>,
}

fn usage_path(root: &Path) -> Result<PathBuf, MicaError> {
    crate::internal::internal_file_path(root, USAGE_FILE)
}

pub(super) fn load_counts(store: &VaultStore) -> Result<BTreeMap<String, u64>, MicaError> {
    let path = usage_path(store.root())?;
    match fs::read_to_string(&path) {
        Ok(raw) => {
            let state: UsageState =
                serde_json::from_str(&raw).map_err(|err| MicaError::Config {
                    path: path.clone(),
                    message: format!("invalid template usage state: {err}"),
                })?;
            Ok(state.counts)
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
        Err(source) => Err(MicaError::Io { path, source }),
    }
}

/// Load usage counts for ancillary/read paths: propagate internal-path
/// confinement rejections, but tolerate ordinary read/parse failures.
pub(super) fn load_counts_lenient(store: &VaultStore) -> Result<BTreeMap<String, u64>, MicaError> {
    match load_counts(store) {
        Ok(counts) => Ok(counts),
        Err(err) if err.is_confinement_rejection() => Err(err),
        Err(_) => Ok(BTreeMap::new()),
    }
}

fn write_counts(store: &VaultStore, counts: &BTreeMap<String, u64>) -> Result<(), MicaError> {
    let path = usage_path(store.root())?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|source| MicaError::Io {
            path: parent.to_path_buf(),
            source,
        })?;
    }
    let rendered = serde_json::to_string_pretty(&UsageState {
        counts: counts.clone(),
    })
    .map_err(|err| MicaError::InvalidOperation(err.to_string()))?;
    let io_err = |source: std::io::Error| MicaError::Io {
        path: path.clone(),
        source,
    };
    let mut temp = tempfile::NamedTempFile::new_in(store.root()).map_err(io_err)?;
    temp.write_all(rendered.as_bytes()).map_err(io_err)?;
    temp.persist(&path).map_err(|err| MicaError::Io {
        path: path.clone(),
        source: err.error,
    })?;
    Ok(())
}

pub(crate) fn record_template_use(store: &VaultStore, name: &str) -> Result<(), MicaError> {
    let normalized = super::files::validate_template_name(name)?;
    let _lock = store.lock_writes()?;
    let mut counts = load_counts(store)?;
    *counts.entry(normalized).or_insert(0) += 1;
    write_counts(store, &counts)
}

pub(super) fn remove_count(store: &VaultStore, name: &str) -> Result<(), MicaError> {
    let _lock = store.lock_writes()?;
    let mut counts = load_counts(store)?;
    if counts.remove(name).is_some() {
        write_counts(store, &counts)?;
    }
    Ok(())
}
