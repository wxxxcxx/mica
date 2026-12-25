//! Reverse-reference table mapping vault-relative asset paths to referencing notes.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Component, Path, PathBuf};

use crate::error::MicaError;
use crate::model::NoteId;
use crate::parse::{extract_markdown_link_targets, parse_note};
use crate::store::{VaultStore, is_markdown_path};
use crate::trash::TrashEntry;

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

/// A markdown note discovered by the full-vault reference scan.
struct ScannedNote {
    id: NoteId,
    path: PathBuf,
}

fn io_error(path: impl Into<PathBuf>, source: std::io::Error) -> MicaError {
    MicaError::Io {
        path: path.into(),
        source,
    }
}

fn list_dir(path: &Path) -> Result<Vec<(PathBuf, fs::FileType)>, MicaError> {
    let entries = fs::read_dir(path).map_err(|source| io_error(path, source))?;
    let mut items = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|source| io_error(path, source))?;
        let entry_path = entry.path();
        let file_type = entry
            .file_type()
            .map_err(|source| io_error(&entry_path, source))?;
        items.push((entry_path, file_type));
    }
    Ok(items)
}

fn collect_vault_notes(store: &VaultStore, out: &mut Vec<ScannedNote>) -> Result<(), MicaError> {
    for (path, file_type) in list_dir(store.root())? {
        let name = path.file_name().and_then(|value| value.to_str());
        if name == Some(".git") {
            continue;
        }
        if name == Some(".mica") {
            if file_type.is_symlink() {
                return Err(MicaError::InvalidOperation(format!(
                    "vault internal directory must not be a symlink: {}",
                    path.display()
                )));
            }
            if file_type.is_dir() {
                collect_mica_notes(store, &path, out)?;
            }
            continue;
        }
        collect_normal_entry(store, &path, &file_type, out)?;
    }
    Ok(())
}

fn collect_normal_dir(
    store: &VaultStore,
    dir: &Path,
    out: &mut Vec<ScannedNote>,
) -> Result<(), MicaError> {
    for (path, file_type) in list_dir(dir)? {
        if matches!(
            path.file_name().and_then(|value| value.to_str()),
            Some(".git" | ".mica")
        ) {
            continue;
        }
        collect_normal_entry(store, &path, &file_type, out)?;
    }
    Ok(())
}

fn collect_normal_entry(
    store: &VaultStore,
    path: &Path,
    file_type: &fs::FileType,
    out: &mut Vec<ScannedNote>,
) -> Result<(), MicaError> {
    if file_type.is_dir() {
        return collect_normal_dir(store, path, out);
    }
    if file_type.is_file() {
        if is_markdown_path(path) {
            push_relative_note(store, path, out)?;
        }
        return Ok(());
    }
    if file_type.is_symlink() && is_markdown_path(path) {
        let canonical = match fs::canonicalize(path) {
            Ok(canonical) => canonical,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(source) => return Err(io_error(path, source)),
        };
        if canonical.starts_with(store.root()) && canonical.is_file() {
            push_relative_note(store, path, out)?;
        }
    }
    Ok(())
}

fn push_relative_note(
    store: &VaultStore,
    path: &Path,
    out: &mut Vec<ScannedNote>,
) -> Result<(), MicaError> {
    let rel = relative_slash_path(store.root(), path).ok_or_else(|| {
        MicaError::InvalidOperation(format!("cannot derive note id for {}", path.display()))
    })?;
    out.push(ScannedNote {
        id: NoteId::new(rel)?,
        path: path.to_path_buf(),
    });
    Ok(())
}

fn collect_mica_notes(
    store: &VaultStore,
    mica_dir: &Path,
    out: &mut Vec<ScannedNote>,
) -> Result<(), MicaError> {
    for (path, file_type) in list_dir(mica_dir)? {
        // Templates reference attachments too; scan them like trash so
        // orphan cleanup never deletes a template-referenced asset.
        if path.file_name().and_then(|value| value.to_str()) == Some("templates") {
            if file_type.is_symlink() {
                return Err(MicaError::InvalidOperation(format!(
                    "templates directory must not be a symlink: {}",
                    path.display()
                )));
            }
            if file_type.is_dir() {
                collect_normal_dir(store, &path, out)?;
            }
            continue;
        }
        if path.file_name().and_then(|value| value.to_str()) != Some("trash") {
            continue;
        }
        if file_type.is_symlink() {
            return Err(MicaError::InvalidOperation(format!(
                "trash directory must not be a symlink: {}",
                path.display()
            )));
        }
        if file_type.is_dir() {
            collect_trash_dir(store, &path, out)?;
        }
    }
    Ok(())
}

fn collect_trash_dir(
    store: &VaultStore,
    trash_dir: &Path,
    out: &mut Vec<ScannedNote>,
) -> Result<(), MicaError> {
    for (path, file_type) in list_dir(trash_dir)? {
        if file_type.is_dir() {
            collect_trash_entry(store, &path, out)?;
        } else if file_type.is_file() && is_markdown_path(&path) {
            push_relative_note(store, &path, out)?;
        } else if file_type.is_symlink() && is_markdown_path(&path) {
            collect_normal_entry(store, &path, &file_type, out)?;
        }
    }
    Ok(())
}

fn collect_trash_entry(
    store: &VaultStore,
    entry_dir: &Path,
    out: &mut Vec<ScannedNote>,
) -> Result<(), MicaError> {
    let meta = read_trash_meta(entry_dir)?;
    let content = entry_dir.join("content");
    collect_trash_files(store, entry_dir, entry_dir, &content, meta.as_ref(), out)
}

fn collect_trash_files(
    store: &VaultStore,
    entry_dir: &Path,
    dir: &Path,
    content: &Path,
    meta: Option<&TrashEntry>,
    out: &mut Vec<ScannedNote>,
) -> Result<(), MicaError> {
    for (path, file_type) in list_dir(dir)? {
        let name = path.file_name().and_then(|value| value.to_str());
        if dir == entry_dir && name == Some("meta.json") {
            continue;
        }
        if file_type.is_dir() {
            collect_trash_files(store, entry_dir, &path, content, meta, out)?;
            continue;
        }
        if file_type.is_symlink() {
            if is_markdown_path(&path)
                && let Ok(canonical) = fs::canonicalize(&path)
                && canonical.starts_with(store.root())
                && canonical.is_file()
            {
                push_trash_note(store, &path, content, meta, out)?;
            }
            continue;
        }
        if !file_type.is_file() {
            continue;
        }
        if !is_markdown_path(&path) && path != content {
            continue;
        }
        push_trash_note(store, &path, content, meta, out)?;
    }
    Ok(())
}

fn push_trash_note(
    store: &VaultStore,
    path: &Path,
    content: &Path,
    meta: Option<&TrashEntry>,
    out: &mut Vec<ScannedNote>,
) -> Result<(), MicaError> {
    if let Some(meta) = meta
        && let Ok(rel) = path.strip_prefix(content)
    {
        let base = meta.original_path.trim_end_matches('/');
        let id = if rel.as_os_str().is_empty() {
            NoteId::new(meta.original_path.clone())?
        } else {
            let rel_slash = rel.to_string_lossy().replace('\\', "/");
            NoteId::new(format!("{base}/{rel_slash}"))?
        };
        out.push(ScannedNote {
            id,
            path: path.to_path_buf(),
        });
        return Ok(());
    }
    push_relative_note(store, path, out)
}

fn read_trash_meta(entry_dir: &Path) -> Result<Option<TrashEntry>, MicaError> {
    let path = entry_dir.join("meta.json");
    let text = match fs::read_to_string(&path) {
        Ok(text) => text,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(source) => return Err(io_error(&path, source)),
    };
    let entry = serde_json::from_str(&text).map_err(|err| {
        MicaError::InvalidOperation(format!(
            "cannot parse trash metadata {}: {err}",
            path.display()
        ))
    })?;
    Ok(Some(entry))
}

/// Build a reverse-reference map from vault-relative asset path to referencing notes.
///
/// Scans every markdown file in the vault (including templates, hidden/ignored
/// notes and trashed notes) so orphan cleanup never deletes a referenced asset.
/// Any unreadable file, traversal error or note parse diagnostic aborts the scan
/// conservatively before callers can delete anything.
pub(crate) fn build_ref_map(
    store: &VaultStore,
) -> Result<BTreeMap<String, BTreeSet<NoteId>>, MicaError> {
    let root = store.root();
    let mut notes = Vec::new();
    collect_vault_notes(store, &mut notes)?;
    notes.sort_by(|left, right| left.id.cmp(&right.id));
    let mut refs: BTreeMap<String, BTreeSet<NoteId>> = BTreeMap::new();
    for note in notes {
        let content =
            fs::read_to_string(&note.path).map_err(|source| io_error(&note.path, source))?;
        let parsed = parse_note(note.id.clone(), &content, None);
        if let Some(diagnostic) = parsed.diagnostics.first() {
            return Err(MicaError::InvalidOperation(format!(
                "cannot scan {} for attachment references: {}",
                note.id, diagnostic.message
            )));
        }
        let mut targets: Vec<String> = parsed
            .assets
            .into_iter()
            .map(|asset| asset.target)
            .collect();
        if let Some(icon) = parsed.frontmatter.icon {
            targets.push(icon);
        }
        targets.extend(extract_markdown_link_targets(&content));
        for target in targets {
            let Some(normalized) = normalize_asset_target(&target) else {
                continue;
            };
            let Some(resolved) = resolve_asset_candidate(root, &note.id, &normalized) else {
                continue;
            };
            let Some(rel) = relative_slash_path(root, &resolved) else {
                continue;
            };
            refs.entry(rel).or_default().insert(note.id.clone());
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
