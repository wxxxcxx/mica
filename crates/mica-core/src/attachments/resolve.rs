//! Vault-wide fallback resolution for embedded assets.
//!
//! Obsidian-style embeds (`![[pic.png]]`) name a file by bare filename
//! or partial path, and migrated vaults keep media outside the managed
//! attachments directory. The exact managed path is tried first; only
//! when that misses does this scan the vault for a media file whose
//! path ends with the target (or whose name matches a bare filename),
//! preferring the candidate nearest the referencing note.

use std::fs;
use std::path::PathBuf;

use crate::config::VaultConfig;
use crate::error::MicaError;
use crate::store::VaultStore;

use super::paths::validate_rel_path;
use super::refs::relative_slash_path;
use super::{collect_files, io_error, read_asset_bytes};

/// Extensions the vault-wide fallback may serve. Deliberately media
/// only: notes, config, and markup must never become readable through
/// an embed target.
const EMBEDDABLE_EXTENSIONS: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "avif", "pdf", "mp4", "webm",
    "mov", "mp3", "wav", "ogg", "m4a", "flac",
];

fn is_embeddable(rel_path: &str) -> bool {
    let Some((_, extension)) = rel_path.rsplit_once('.') else {
        return false;
    };
    EMBEDDABLE_EXTENSIONS.contains(&extension.to_ascii_lowercase().as_str())
}

fn segments(path: &str) -> Vec<String> {
    path.split('/')
        .filter(|segment| !segment.is_empty() && *segment != ".")
        .map(|segment| segment.to_ascii_lowercase())
        .collect()
}

/// Whether `candidate` (vault-relative, slash separated) matches the
/// embed `target`: exact path, path suffix for partial targets, or
/// basename for bare filenames. A target containing `/` never falls
/// back to basename guessing.
fn matches_target(candidate: &str, target: &str) -> bool {
    let candidate_segments = segments(candidate);
    let target_segments = segments(target);
    if target_segments.is_empty() || candidate_segments.len() < target_segments.len() {
        return false;
    }
    candidate_segments[candidate_segments.len() - target_segments.len()..] == target_segments[..]
}

/// Sort key: same directory as the note first, then longest shared
/// directory prefix, then shallowest, then lexicographic.
fn candidate_rank(candidate: &str, note_dir: &[String]) -> (bool, usize, usize, String) {
    let candidate_segments = segments(candidate);
    let candidate_dir = &candidate_segments[..candidate_segments.len().saturating_sub(1)];
    let shared = candidate_dir
        .iter()
        .zip(note_dir.iter())
        .take_while(|(left, right)| left == right)
        .count();
    (
        candidate_dir != note_dir,
        usize::MAX - shared,
        candidate_segments.len(),
        candidate.to_owned(),
    )
}

/// Read an embedded asset, resolving bare filenames and partial paths
/// against the whole vault when the managed-attachments path misses.
/// `near_note` is the referencing note's vault-relative path, used
/// only to rank same-name candidates.
pub fn read_asset_bytes_near(
    store: &VaultStore,
    config: &VaultConfig,
    rel_path: &str,
    near_note: Option<&str>,
) -> Result<Vec<u8>, MicaError> {
    let original_error = match read_asset_bytes(store, config, rel_path) {
        Ok(bytes) => return Ok(bytes),
        Err(err) => err,
    };
    // Traversal, absolute, and hidden targets keep the original
    // refusal; the fallback only ever widens *where* a clean media
    // target may be found.
    if validate_rel_path(rel_path).is_err() || !is_embeddable(rel_path) {
        return Err(original_error);
    }
    let root = store.root();
    let mut files: Vec<PathBuf> = Vec::new();
    collect_files(root, root, &mut files)?;
    let note_dir = near_note
        .map(|note| {
            let mut parts = segments(note);
            parts.pop();
            parts
        })
        .unwrap_or_default();
    let mut candidates: Vec<String> = files
        .iter()
        .filter_map(|path| relative_slash_path(root, path))
        .filter(|candidate| matches_target(candidate, rel_path))
        .collect();
    candidates.sort_by(|left, right| {
        candidate_rank(left, &note_dir).cmp(&candidate_rank(right, &note_dir))
    });
    let Some(best) = candidates.first() else {
        return Err(original_error);
    };
    let abs = root.join(best);
    let canonical = fs::canonicalize(&abs).map_err(|source| io_error(&abs, source))?;
    if !canonical.starts_with(root) || !canonical.is_file() {
        return Err(MicaError::PathOutsideVault(canonical));
    }
    fs::read(&canonical).map_err(|source| io_error(&canonical, source))
}
