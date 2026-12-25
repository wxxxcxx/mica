//! Persisted health-issue dismissals keyed by issue id and note content hash.

use std::collections::BTreeMap;
use std::fs;
use std::io::Write;

use serde::{Deserialize, Serialize};

use crate::error::MicaError;
use crate::store::VaultStore;

const DISMISSED_FILE: &str = ".mica/health-dismissed.toml";

#[derive(Debug, Default, Serialize, Deserialize)]
struct DismissedFile {
    #[serde(default)]
    dismissed: BTreeMap<String, String>,
}

fn dismissed_path(store: &VaultStore) -> Result<std::path::PathBuf, MicaError> {
    crate::internal::internal_file_path(store.root(), DISMISSED_FILE)
}

pub(super) fn load(store: &VaultStore) -> Result<BTreeMap<String, String>, MicaError> {
    let path = dismissed_path(store)?;
    match fs::read_to_string(&path) {
        Ok(raw) => {
            let parsed: DismissedFile = toml::from_str(&raw).map_err(|err| MicaError::Config {
                path: path.clone(),
                message: format!("invalid dismissed health state: {err}"),
            })?;
            Ok(parsed.dismissed)
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
        Err(source) => Err(MicaError::Io { path, source }),
    }
}

fn quote(value: &str) -> String {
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

fn save(store: &VaultStore, dismissed: &BTreeMap<String, String>) -> Result<(), MicaError> {
    let path = dismissed_path(store)?;
    let parent = path
        .parent()
        .ok_or_else(|| MicaError::InvalidOperation("invalid dismissed state path".to_owned()))?;
    fs::create_dir_all(parent).map_err(|source| MicaError::Io {
        path: parent.to_path_buf(),
        source,
    })?;
    let mut rendered = String::from("[dismissed]\n");
    for (key, hash) in dismissed {
        rendered.push_str(&format!("{} = {}\n", quote(key), quote(hash)));
    }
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

pub(super) fn dismiss(
    store: &VaultStore,
    issue_id: &str,
    content_hash: &str,
) -> Result<(), MicaError> {
    let _lock = store.lock_writes()?;
    let mut dismissed = load(store)?;
    dismissed.insert(issue_id.to_owned(), content_hash.to_owned());
    save(store, &dismissed)
}
