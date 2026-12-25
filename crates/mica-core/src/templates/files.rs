//! Confined template file discovery and reading.

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

use crate::config::{VaultConfig, validate_and_normalize_relative_dir};
use crate::error::MicaError;
use crate::index::FileDiagnostic;
use crate::store::VaultStore;

const MAX_TEMPLATE_DEPTH: usize = 8;
const MAX_TEMPLATE_SIZE: u64 = 1024 * 1024;

#[derive(Debug, Clone)]
pub(super) struct TemplateEntry {
    pub(super) name: String,
    pub(super) rel_path: String,
    pub(super) abs_path: PathBuf,
}

pub(super) struct TemplateScan {
    pub(super) dir_name: String,
    pub(super) base_canonical: Option<PathBuf>,
    pub(super) entries: Vec<TemplateEntry>,
    pub(super) diagnostics: Vec<FileDiagnostic>,
}

pub(super) fn templates_dir(config: &VaultConfig) -> Result<String, MicaError> {
    validate_and_normalize_relative_dir("templates.dir", &config.templates.dir)
}

pub(super) fn validate_template_name(raw: &str) -> Result<String, MicaError> {
    let trimmed = raw.trim().replace('\\', "/");
    let without_suffix = if trimmed.len() > 3
        && trimmed.is_char_boundary(trimmed.len() - 3)
        && trimmed[trimmed.len() - 3..].eq_ignore_ascii_case(".md")
    {
        &trimmed[..trimmed.len() - 3]
    } else {
        trimmed.as_str()
    };
    if without_suffix.is_empty() || without_suffix.starts_with('/') {
        return Err(MicaError::InvalidOperation(format!(
            "invalid template name: {raw}"
        )));
    }
    for segment in without_suffix.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." || segment.starts_with('.') {
            return Err(MicaError::InvalidOperation(format!(
                "invalid template name: {raw}"
            )));
        }
    }
    Ok(without_suffix.to_owned())
}

pub(super) fn scan_templates(
    store: &VaultStore,
    config: &VaultConfig,
) -> Result<TemplateScan, MicaError> {
    let dir_name = templates_dir(config)?;
    let base = store.special_dir_path(&dir_name)?;
    let mut scan = TemplateScan {
        dir_name,
        base_canonical: None,
        entries: Vec::new(),
        diagnostics: Vec::new(),
    };
    if !base.exists() {
        return Ok(scan);
    }
    let canonical = fs::canonicalize(&base).map_err(|source| MicaError::Io {
        path: base.clone(),
        source,
    })?;
    if canonical != base || !canonical.starts_with(store.root()) {
        return Err(MicaError::PathOutsideVault(canonical));
    }
    let mut visited = BTreeSet::new();
    collect_dir(
        &scan.dir_name,
        &canonical,
        &canonical,
        "",
        0,
        &mut visited,
        &mut scan.entries,
        &mut scan.diagnostics,
    )?;
    scan.entries
        .sort_by(|left, right| left.name.cmp(&right.name));
    scan.diagnostics
        .sort_by(|left, right| left.path.cmp(&right.path));
    scan.base_canonical = Some(canonical);
    Ok(scan)
}

#[allow(clippy::too_many_arguments)]
fn collect_dir(
    dir_name: &str,
    base: &Path,
    dir: &Path,
    rel_prefix: &str,
    depth: usize,
    visited: &mut BTreeSet<PathBuf>,
    out: &mut Vec<TemplateEntry>,
    diagnostics: &mut Vec<FileDiagnostic>,
) -> Result<(), MicaError> {
    if depth > MAX_TEMPLATE_DEPTH {
        diagnostics.push(FileDiagnostic {
            path: dir
                .strip_prefix(base)
                .unwrap_or(dir)
                .to_string_lossy()
                .replace('\\', "/"),
            message: format!("template directory depth exceeds {MAX_TEMPLATE_DEPTH}"),
        });
        return Ok(());
    }
    let canonical_dir = match fs::canonicalize(dir) {
        Ok(path) => path,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(source) => {
            return Err(MicaError::Io {
                path: dir.to_path_buf(),
                source,
            });
        }
    };
    if !canonical_dir.starts_with(base) {
        return Err(MicaError::PathOutsideVault(canonical_dir));
    }
    if !visited.insert(canonical_dir.clone()) {
        return Ok(());
    }
    let read = match fs::read_dir(&canonical_dir) {
        Ok(read) => read,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(source) => {
            return Err(MicaError::Io {
                path: canonical_dir,
                source,
            });
        }
    };
    let mut paths = Vec::new();
    for entry in read {
        let entry = entry.map_err(|source| MicaError::Io {
            path: dir.to_path_buf(),
            source,
        })?;
        paths.push(entry.path());
    }
    paths.sort();
    for path in paths {
        let Some(file_name) = path.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        if file_name.starts_with('.') {
            continue;
        }
        let rel = if rel_prefix.is_empty() {
            file_name.to_owned()
        } else {
            format!("{rel_prefix}/{file_name}")
        };
        let meta = match fs::symlink_metadata(&path) {
            Ok(meta) => meta,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
            Err(source) => {
                return Err(MicaError::Io {
                    path: path.clone(),
                    source,
                });
            }
        };
        if meta.file_type().is_symlink() {
            diagnostics.push(FileDiagnostic {
                path: format!("{dir_name}/{rel}"),
                message: "symlink template entries are not followed".to_owned(),
            });
            continue;
        }
        if meta.file_type().is_dir() {
            collect_dir(
                dir_name,
                base,
                &path,
                &rel,
                depth + 1,
                visited,
                out,
                diagnostics,
            )?;
            continue;
        }
        if !meta.file_type().is_file() {
            continue;
        }
        if !path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
        {
            continue;
        }
        if meta.len() > MAX_TEMPLATE_SIZE {
            diagnostics.push(FileDiagnostic {
                path: format!("{dir_name}/{rel}"),
                message: format!("template exceeds {MAX_TEMPLATE_SIZE} bytes"),
            });
            continue;
        }
        let Some(name) = rel
            .len()
            .checked_sub(3)
            .map(|cut| &rel[..cut])
            .filter(|_| rel.is_char_boundary(rel.len() - 3))
        else {
            continue;
        };
        out.push(TemplateEntry {
            name: name.to_owned(),
            rel_path: format!("{dir_name}/{rel}"),
            abs_path: path,
        });
    }
    Ok(())
}

pub(super) fn read_entry(
    base: &Path,
    entry: &TemplateEntry,
    name: &str,
) -> Result<String, MicaError> {
    let meta = match fs::symlink_metadata(&entry.abs_path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Err(MicaError::TemplateNotFound(name.to_owned()));
        }
        Err(source) => {
            return Err(MicaError::Io {
                path: entry.abs_path.clone(),
                source,
            });
        }
    };
    if meta.file_type().is_symlink() {
        return Err(MicaError::InvalidOperation(format!(
            "template is a symlink: {}",
            entry.rel_path
        )));
    }
    let canonical = match fs::canonicalize(&entry.abs_path) {
        Ok(path) => path,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Err(MicaError::TemplateNotFound(name.to_owned()));
        }
        Err(source) => {
            return Err(MicaError::Io {
                path: entry.abs_path.clone(),
                source,
            });
        }
    };
    if !canonical.starts_with(base) {
        return Err(MicaError::PathOutsideVault(canonical));
    }
    let metadata = fs::metadata(&canonical).map_err(|source| MicaError::Io {
        path: canonical.clone(),
        source,
    })?;
    if !metadata.is_file() {
        return Err(MicaError::InvalidOperation(format!(
            "template is not a regular file: {}",
            entry.rel_path
        )));
    }
    if metadata.len() > MAX_TEMPLATE_SIZE {
        return Err(MicaError::InvalidOperation(format!(
            "template exceeds {MAX_TEMPLATE_SIZE} bytes: {}",
            entry.rel_path
        )));
    }
    match fs::read_to_string(&canonical) {
        Ok(content) => Ok(content),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            Err(MicaError::TemplateNotFound(name.to_owned()))
        }
        Err(source) => Err(MicaError::Io {
            path: canonical,
            source,
        }),
    }
}

pub(super) fn find_entry<'a>(
    scan: &'a TemplateScan,
    normalized: &str,
) -> Option<&'a TemplateEntry> {
    scan.entries
        .iter()
        .find(|entry| entry.name == normalized)
        .or_else(|| {
            scan.entries
                .iter()
                .find(|entry| entry.name.eq_ignore_ascii_case(normalized))
        })
}

pub(super) fn load_template(
    store: &VaultStore,
    config: &VaultConfig,
    raw_name: &str,
) -> Result<(TemplateEntry, String), MicaError> {
    let normalized = validate_template_name(raw_name)?;
    let scan = scan_templates(store, config)?;
    let Some(entry) = find_entry(&scan, &normalized) else {
        return Err(MicaError::TemplateNotFound(normalized));
    };
    let base = scan
        .base_canonical
        .as_deref()
        .ok_or_else(|| MicaError::TemplateNotFound(normalized.clone()))?;
    let content = read_entry(base, entry, &normalized)?;
    Ok((entry.clone(), content))
}
