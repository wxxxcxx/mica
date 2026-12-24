//! Reverse-reference table mapping vault-relative asset paths to referencing notes.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Component, Path, PathBuf};

use crate::error::MicaError;
use crate::index::VaultIndex;
use crate::model::NoteId;
use crate::store::VaultStore;

const EXTERNAL_PREFIXES: [&str; 4] = ["http://", "https://", "data:", "mailto:"];

/// Whether an asset target is an external URL that never resolves to a vault file.
fn is_external_target(target: &str) -> bool {
    let lowered = target.trim().to_ascii_lowercase();
    EXTERNAL_PREFIXES
        .iter()
        .any(|prefix| lowered.starts_with(prefix))
}

/// Normalize a raw asset target: drop fragment/query, unify separators and percent-decode.
pub(crate) fn normalize_asset_target(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || is_external_target(trimmed) {
        return None;
    }
    let cut = trimmed.find(['#', '?']).unwrap_or(trimmed.len());
    let without_suffix = &trimmed[..cut];
    let slashed = without_suffix.replace('\\', "/");
    let decoded = percent_decode(&slashed);
    let normalized = decoded.trim();
    if normalized.is_empty() {
        None
    } else {
        Some(normalized.to_owned())
    }
}

/// Decode `%XX` escapes into bytes; invalid escapes are kept verbatim.
fn percent_decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            let high = hex_value(bytes[index + 1]);
            let low = hex_value(bytes[index + 2]);
            if let (Some(high), Some(low)) = (high, low) {
                out.push((high << 4) | low);
                index += 3;
                continue;
            }
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| raw.to_owned())
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

/// Convert a vault-relative path into a forward-slash string.
pub(crate) fn relative_slash_path(root: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?;
    let mut parts = Vec::new();
    for component in rel.components() {
        match component {
            Component::Normal(segment) => parts.push(segment.to_string_lossy().into_owned()),
            Component::CurDir => {}
            _ => return None,
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("/"))
    }
}

/// Build a reverse-reference map from vault-relative asset path to referencing notes.
pub(crate) fn build_ref_map(
    store: &VaultStore,
    index: &VaultIndex,
) -> Result<BTreeMap<String, BTreeSet<NoteId>>, MicaError> {
    let root = store.root();
    let mut refs: BTreeMap<String, BTreeSet<NoteId>> = BTreeMap::new();
    for (note_id, note) in index.notes() {
        for asset in &note.assets {
            let Some(normalized) = normalize_asset_target(&asset.target) else {
                continue;
            };
            let Some(resolved) = resolve_asset_candidate(root, note_id, &normalized) else {
                continue;
            };
            let Some(rel) = relative_slash_path(root, &resolved) else {
                continue;
            };
            refs.entry(rel).or_default().insert(note_id.clone());
        }
    }
    Ok(refs)
}

/// Resolve a normalized asset target relative to the note directory, then the vault root.
fn resolve_asset_candidate(root: &Path, note_id: &NoteId, normalized: &str) -> Option<PathBuf> {
    let mut candidates = Vec::new();
    let parent = note_id.parent_dir();
    if parent.is_empty() {
        candidates.push(root.join(normalized));
    } else {
        candidates.push(root.join(parent).join(normalized));
        candidates.push(root.join(normalized));
    }
    for candidate in candidates {
        let Ok(canonical) = fs::canonicalize(&candidate) else {
            continue;
        };
        if canonical.starts_with(root) && canonical.is_file() {
            return Some(canonical);
        }
    }
    None
}
