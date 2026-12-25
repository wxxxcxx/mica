//! Text-attachment scanning and indexing helpers.

use std::fs;
use std::path::Path;

use crate::error::MicaError;
use crate::model::NoteId;
use crate::store::{VaultStore, system_time_to_nanos};

/// Maximum size of a text attachment indexed for full-text search.
pub const MAX_TEXT_ATTACHMENT_BYTES: u64 = 1024 * 1024;

#[derive(Debug, Clone)]
pub(crate) struct ScannedAttachment {
    pub path: String,
    pub mtime_ns: i64,
    pub size: u64,
    pub content_hash: String,
    pub text: String,
}

#[derive(Debug, Clone)]
pub(crate) struct IndexedAttachment {
    pub mtime_ns: i64,
    pub size: u64,
    pub content_hash: String,
    pub text: String,
}

pub(crate) fn attachment_title(path: &str) -> String {
    path.rsplit('/').next().unwrap_or(path).to_owned()
}

pub(crate) fn attachment_search_docs(items: &[ScannedAttachment]) -> Vec<(NoteId, String, String)> {
    items
        .iter()
        .filter_map(|item| {
            let id = NoteId::new(item.path.clone()).ok()?;
            Some((id, attachment_title(&item.path), item.text.clone()))
        })
        .collect()
}

pub(crate) fn scan_text_attachments(
    store: &VaultStore,
) -> Result<Vec<ScannedAttachment>, MicaError> {
    let base = store.root().join(store.attachments_directory());
    if !base.exists() {
        return Ok(Vec::new());
    }
    let canonical_base = fs::canonicalize(&base).map_err(|source| MicaError::Io {
        path: base.clone(),
        source,
    })?;
    if !canonical_base.starts_with(store.root()) {
        return Err(MicaError::PathOutsideVault(canonical_base));
    }
    if !canonical_base.is_dir() {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    collect_dir(store, &canonical_base, &mut out)?;
    out.sort_by(|left, right| left.path.cmp(&right.path));
    Ok(out)
}

fn is_text_attachment(name: &str) -> bool {
    let Some((_, ext)) = name.rsplit_once('.') else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "txt"
            | "text"
            | "md"
            | "markdown"
            | "csv"
            | "tsv"
            | "json"
            | "jsonl"
            | "log"
            | "yaml"
            | "yml"
            | "toml"
            | "xml"
            | "html"
            | "htm"
            | "css"
            | "js"
            | "jsx"
            | "ts"
            | "tsx"
            | "rs"
            | "py"
            | "sh"
            | "bash"
            | "zsh"
            | "ini"
            | "cfg"
            | "conf"
            | "sql"
    )
}

fn collect_dir(
    store: &VaultStore,
    dir: &Path,
    out: &mut Vec<ScannedAttachment>,
) -> Result<(), MicaError> {
    let entries = fs::read_dir(dir).map_err(|source| MicaError::Io {
        path: dir.to_path_buf(),
        source,
    })?;
    for entry in entries {
        let entry = entry.map_err(|source| MicaError::Io {
            path: dir.to_path_buf(),
            source,
        })?;
        let path = entry.path();
        let file_type = entry.file_type().map_err(|source| MicaError::Io {
            path: path.clone(),
            source,
        })?;
        if file_type.is_symlink() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|value| value.to_str()) else {
            continue;
        };
        if file_type.is_dir() {
            if name.starts_with('.') || matches!(name, "node_modules" | "target") {
                continue;
            }
            collect_dir(store, &path, out)?;
            continue;
        }
        if !file_type.is_file() || name.starts_with('.') {
            continue;
        }
        if !is_text_attachment(name) {
            continue;
        }
        let Ok(metadata) = fs::metadata(&path) else {
            continue;
        };
        let size = metadata.len();
        if size > MAX_TEXT_ATTACHMENT_BYTES {
            continue;
        }
        let Ok(relative) = path.strip_prefix(store.root()) else {
            continue;
        };
        let Some(rel) = relative.to_str() else {
            continue;
        };
        let rel = rel.replace('\\', "/");
        let Ok(bytes) = fs::read(&path) else {
            continue;
        };
        if bytes.contains(&0) {
            continue;
        }
        let Ok(text) = String::from_utf8(bytes) else {
            continue;
        };
        let modified = metadata.modified().map_err(|source| MicaError::Io {
            path: path.clone(),
            source,
        })?;
        let content_hash = VaultStore::hash_content(&text);
        out.push(ScannedAttachment {
            path: rel,
            mtime_ns: system_time_to_nanos(modified),
            size,
            content_hash,
            text,
        });
    }
    Ok(())
}
