//! Legacy vault-layout migration, run automatically when a vault is opened
//! (via `resolve_vault_config`).
//!
//! Old layout → new layout:
//! - `.mica.toml` → `.mica/config.toml` (if both exist, the new file wins and
//!   the legacy file is parked at `.mica/legacy-config.toml`, never
//!   overwritten; if that name is taken the legacy file stays, ignored).
//! - `templates/` (or the legacy `[templates] dir`/`directory` target) →
//!   `.mica/templates/`, file by file; existing destination files are never
//!   overwritten — conflicts stay in place and are reported.
//! - `inbox/` → `Inbox/` and `assets/` → `Assets/`, only when the directory
//!   is not explicitly configured and the new name does not already exist.
//!   If both names exist, both are left alone and the conflict is reported.
//! - Legacy config keys are rewritten: `[templates]` is dropped once its
//!   contents are migrated, `attachments.dir` becomes `attachments.directory`.
//! - Markdown references to a renamed directory (`assets/…`, `inbox/…` in
//!   links, embeds and cover/icon frontmatter) are rewritten to the new
//!   name so existing notes keep resolving.
//!
//! Migration is idempotent: a `.mica/layout-migrated` marker stops directory
//! migration from running again (so a `templates/` folder created later is an
//! ordinary folder). The marker is only written when no conflicts remain,
//! so unresolved conflicts are retried on the next open. Nothing is deleted
//! except empty legacy directories and the moved legacy config file.

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::MicaError;

use super::{
    CONFIG_FILE_NAME, DEFAULT_ATTACHMENTS_DIRECTORY, DEFAULT_INBOX_DIRECTORY,
    LEGACY_ATTACHMENTS_DIRECTORY, LEGACY_CONFIG_BACKUP_NAME, LEGACY_CONFIG_FILE_NAME,
    LEGACY_INBOX_DIRECTORY, LEGACY_TEMPLATES_DIRECTORY, TEMPLATES_DIRECTORY, config_file_path,
    park_legacy_config_file, readable_config_path, validate_and_normalize_relative_dir,
    write_config_atomically,
};

const LAYOUT_MARKER: &str = ".mica/layout-migrated";

/// What a legacy-layout migration did (or could not do).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct LayoutMigrationReport {
    pub actions: Vec<String>,
    pub conflicts: Vec<String>,
}

impl LayoutMigrationReport {
    pub fn is_empty(&self) -> bool {
        self.actions.is_empty() && self.conflicts.is_empty()
    }
}

/// Migrate a vault from the legacy layout, if needed. Safe to call on every
/// open; a migrated or fresh vault is left untouched.
pub fn migrate_legacy_vault_layout(vault_root: &Path) -> Result<LayoutMigrationReport, MicaError> {
    migrate_inner(vault_root, None, false, false)
}

/// Migration with environment overrides taken into account: a directory set
/// via env is not renamed, and a legacy templates env value names the source.
pub(super) fn migrate_with_env(
    vault_root: &Path,
    templates_source_override: Option<String>,
    skip_inbox_rename: bool,
    skip_attachments_rename: bool,
) -> Result<LayoutMigrationReport, MicaError> {
    migrate_inner(
        vault_root,
        templates_source_override,
        skip_inbox_rename,
        skip_attachments_rename,
    )
}

fn migrate_inner(
    vault_root: &Path,
    templates_source_override: Option<String>,
    skip_inbox_rename: bool,
    skip_attachments_rename: bool,
) -> Result<LayoutMigrationReport, MicaError> {
    let mut report = LayoutMigrationReport::default();
    if !vault_root.is_dir() {
        return Ok(report);
    }
    let legacy_config = vault_root.join(LEGACY_CONFIG_FILE_NAME);
    let marker = vault_root.join(LAYOUT_MARKER);
    let marker_exists = marker.exists();
    if marker_exists && !legacy_config.exists() {
        return Ok(report);
    }
    if !marker_exists && !legacy_layout_present(vault_root) {
        return Ok(report);
    }

    let _lock = crate::store::lock_vault_root(vault_root)?;
    // Re-check under the lock; another process may have migrated already.
    if marker.exists() && !legacy_config.exists() {
        return Ok(report);
    }

    migrate_config_file(vault_root, &mut report)?;

    if !marker.exists() {
        let keys = LegacyKeys::load(vault_root)?;
        migrate_templates(
            vault_root,
            templates_source_override.as_deref(),
            &keys,
            &mut report,
        );
        let mut renamed: Vec<(&str, &str)> = Vec::new();
        if !skip_inbox_rename
            && !keys.inbox_explicit
            && rename_legacy_directory(
                vault_root,
                LEGACY_INBOX_DIRECTORY,
                DEFAULT_INBOX_DIRECTORY,
                &mut report,
            )
        {
            renamed.push((LEGACY_INBOX_DIRECTORY, DEFAULT_INBOX_DIRECTORY));
        }
        if !skip_attachments_rename
            && !keys.attachments_explicit
            && rename_legacy_directory(
                vault_root,
                LEGACY_ATTACHMENTS_DIRECTORY,
                DEFAULT_ATTACHMENTS_DIRECTORY,
                &mut report,
            )
        {
            renamed.push((LEGACY_ATTACHMENTS_DIRECTORY, DEFAULT_ATTACHMENTS_DIRECTORY));
        }
        if !renamed.is_empty() {
            rewrite_markdown_references(vault_root, &renamed, &mut report);
        }
        rewrite_legacy_config_keys(vault_root, &keys, &report)?;
        if report.conflicts.is_empty() {
            write_marker(vault_root)?;
        }
    }

    if vault_root.join(".git").exists() {
        let attachments = effective_attachments_directory(vault_root);
        if let Err(err) = crate::history::sync_mica_gitignore(vault_root, &attachments) {
            report
                .conflicts
                .push(format!("could not update .gitignore: {err}"));
        }
    }
    Ok(report)
}

/// Whether the vault shows any sign of the legacy (or new) layout that makes
/// migration worth running. A completely fresh vault is left alone.
fn legacy_layout_present(vault_root: &Path) -> bool {
    let candidates = [
        LEGACY_CONFIG_FILE_NAME,
        CONFIG_FILE_NAME,
        LEGACY_TEMPLATES_DIRECTORY,
        TEMPLATES_DIRECTORY,
        LEGACY_INBOX_DIRECTORY,
        DEFAULT_INBOX_DIRECTORY,
        LEGACY_ATTACHMENTS_DIRECTORY,
        DEFAULT_ATTACHMENTS_DIRECTORY,
    ];
    candidates.iter().any(|rel| vault_root.join(rel).exists())
}

fn migrate_config_file(
    vault_root: &Path,
    report: &mut LayoutMigrationReport,
) -> Result<(), MicaError> {
    let legacy = vault_root.join(LEGACY_CONFIG_FILE_NAME);
    if !legacy.exists() {
        return Ok(());
    }
    let current = config_file_path(vault_root);
    if current.exists() {
        // New config wins; park the legacy file without overwriting.
        let backup = vault_root.join(LEGACY_CONFIG_BACKUP_NAME);
        if backup.exists() {
            report.conflicts.push(format!(
                "both {CONFIG_FILE_NAME} and {LEGACY_CONFIG_FILE_NAME} exist and \
                 {LEGACY_CONFIG_BACKUP_NAME} is taken; {LEGACY_CONFIG_FILE_NAME} is ignored"
            ));
        } else {
            park_legacy_config_file(vault_root);
            if legacy.exists() {
                report.conflicts.push(format!(
                    "could not park {LEGACY_CONFIG_FILE_NAME}; it is ignored in favour of {CONFIG_FILE_NAME}"
                ));
            } else {
                report.actions.push(format!(
                    "parked legacy {LEGACY_CONFIG_FILE_NAME} at {LEGACY_CONFIG_BACKUP_NAME} \
                     ({CONFIG_FILE_NAME} takes precedence)"
                ));
            }
        }
        return Ok(());
    }
    let parent = current.parent().unwrap_or(vault_root);
    fs::create_dir_all(parent).map_err(|source| MicaError::Io {
        path: parent.to_path_buf(),
        source,
    })?;
    match fs::rename(&legacy, &current) {
        Ok(()) => {
            report.actions.push(format!(
                "moved {LEGACY_CONFIG_FILE_NAME} to {CONFIG_FILE_NAME}"
            ));
            Ok(())
        }
        Err(_) => {
            // Cross-device or racing writer: copy, verify, then remove.
            let raw = fs::read(&legacy).map_err(|source| MicaError::Io {
                path: legacy.clone(),
                source,
            })?;
            write_config_atomically(
                vault_root,
                &current,
                std::str::from_utf8(&raw).map_err(|_| MicaError::Config {
                    path: legacy.clone(),
                    message: "legacy config is not valid UTF-8".to_owned(),
                })?,
            )?;
            fs::remove_file(&legacy).map_err(|source| MicaError::Io {
                path: legacy.clone(),
                source,
            })?;
            report.actions.push(format!(
                "moved {LEGACY_CONFIG_FILE_NAME} to {CONFIG_FILE_NAME}"
            ));
            Ok(())
        }
    }
}

/// Legacy/explicit keys read from the config file before rewriting it.
#[derive(Default)]
struct LegacyKeys {
    templates_source: Option<String>,
    inbox_explicit: bool,
    attachments_explicit: bool,
    attachments_directory: Option<String>,
}

impl LegacyKeys {
    fn load(vault_root: &Path) -> Result<Self, MicaError> {
        let path = readable_config_path(vault_root);
        let raw = match fs::read_to_string(&path) {
            Ok(raw) => raw,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                return Ok(Self::default());
            }
            Err(source) => return Err(MicaError::Io { path, source }),
        };
        let value: toml::Value = toml::from_str(&raw).map_err(|err| MicaError::Config {
            path: path.clone(),
            message: err.to_string(),
        })?;
        let table = value.as_table();
        let nested = |section: &str, key: &str| {
            table
                .and_then(|t| t.get(section))
                .and_then(toml::Value::as_table)
                .and_then(|t| t.get(key))
                .and_then(toml::Value::as_str)
                .map(str::to_owned)
        };
        let attachments_directory =
            nested("attachments", "directory").or_else(|| nested("attachments", "dir"));
        Ok(Self {
            templates_source: nested("templates", "directory")
                .or_else(|| nested("templates", "dir")),
            inbox_explicit: nested("inbox", "directory").is_some(),
            attachments_explicit: attachments_directory.is_some(),
            attachments_directory,
        })
    }
}

fn effective_attachments_directory(vault_root: &Path) -> String {
    LegacyKeys::load(vault_root)
        .ok()
        .and_then(|keys| keys.attachments_directory)
        .map(|dir| dir.trim().trim_matches('/').to_owned())
        .filter(|dir| !dir.is_empty())
        .unwrap_or_else(|| DEFAULT_ATTACHMENTS_DIRECTORY.to_owned())
}

fn migrate_templates(
    vault_root: &Path,
    source_override: Option<&str>,
    keys: &LegacyKeys,
    report: &mut LayoutMigrationReport,
) {
    let source_raw = source_override
        .map(str::to_owned)
        .or_else(|| keys.templates_source.clone())
        .unwrap_or_else(|| LEGACY_TEMPLATES_DIRECTORY.to_owned());
    if source_raw.trim().trim_matches('/') == TEMPLATES_DIRECTORY {
        return;
    }
    let source_rel = match validate_and_normalize_relative_dir("templates.directory", &source_raw) {
        Ok(normalized) => normalized,
        Err(err) => {
            report.conflicts.push(format!(
                "legacy templates directory `{source_raw}` was not migrated: {err}"
            ));
            return;
        }
    };
    let source = vault_root.join(&source_rel);
    if !source.exists() {
        return;
    }
    let Ok(meta) = fs::symlink_metadata(&source) else {
        return;
    };
    if meta.file_type().is_symlink() || !meta.is_dir() {
        report.conflicts.push(format!(
            "legacy templates path `{source_rel}` is not a directory; left in place"
        ));
        return;
    }
    let dest = vault_root.join(TEMPLATES_DIRECTORY);
    let mut moved = 0usize;
    move_contents(
        &source,
        &dest,
        &source_rel,
        TEMPLATES_DIRECTORY,
        report,
        &mut moved,
    );
    remove_empty_dirs(&source);
    if moved > 0 {
        report.actions.push(format!(
            "moved {moved} template file(s) from {source_rel}/ to {TEMPLATES_DIRECTORY}/"
        ));
    }
    if source.exists() {
        report.conflicts.push(format!(
            "legacy templates directory `{source_rel}/` still contains files that \
             conflict with {TEMPLATES_DIRECTORY}/; they were left in place"
        ));
    }
}

fn move_contents(
    source: &Path,
    dest: &Path,
    source_rel: &str,
    dest_rel: &str,
    report: &mut LayoutMigrationReport,
    moved: &mut usize,
) {
    let entries = match fs::read_dir(source) {
        Ok(entries) => entries,
        Err(err) => {
            report
                .conflicts
                .push(format!("could not read {source_rel}/: {err}"));
            return;
        }
    };
    let mut paths: Vec<PathBuf> = entries
        .filter_map(|entry| entry.ok().map(|e| e.path()))
        .collect();
    paths.sort();
    for path in paths {
        let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        let child_source_rel = format!("{source_rel}/{name}");
        let child_dest_rel = format!("{dest_rel}/{name}");
        let child_dest = dest.join(name);
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.is_dir() && !meta.file_type().is_symlink() {
            move_contents(
                &path,
                &child_dest,
                &child_source_rel,
                &child_dest_rel,
                report,
                moved,
            );
            continue;
        }
        if child_dest.exists() || fs::symlink_metadata(&child_dest).is_ok() {
            report.conflicts.push(format!(
                "template conflict: {child_source_rel} not moved because {child_dest_rel} exists"
            ));
            continue;
        }
        if let Some(parent) = child_dest.parent()
            && let Err(err) = fs::create_dir_all(parent)
        {
            report
                .conflicts
                .push(format!("could not create {dest_rel}/: {err}"));
            continue;
        }
        match fs::rename(&path, &child_dest) {
            Ok(()) => *moved += 1,
            Err(_) => match fs::copy(&path, &child_dest) {
                Ok(_) => {
                    let _ = fs::remove_file(&path);
                    *moved += 1;
                }
                Err(err) => report.conflicts.push(format!(
                    "could not move {child_source_rel} to {child_dest_rel}: {err}"
                )),
            },
        }
    }
}

fn remove_empty_dirs(dir: &Path) {
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() && !path.is_symlink() {
                remove_empty_dirs(&path);
            }
        }
    }
    let _ = fs::remove_dir(dir);
}

/// Rename `legacy_name/` to `new_name/` when safe. Returns whether markdown
/// references to the legacy name should be rewritten to the new name (the
/// rename happened, the new directory already exists on its own, or both
/// names are the same directory on a case-insensitive filesystem).
fn rename_legacy_directory(
    vault_root: &Path,
    legacy_name: &str,
    new_name: &str,
    report: &mut LayoutMigrationReport,
) -> bool {
    let legacy = vault_root.join(legacy_name);
    let new = vault_root.join(new_name);
    if !legacy.exists() {
        return new.is_dir();
    }
    let Ok(meta) = fs::symlink_metadata(&legacy) else {
        return false;
    };
    if meta.file_type().is_symlink() || !meta.is_dir() {
        report.conflicts.push(format!(
            "legacy `{legacy_name}` is not a directory; left in place"
        ));
        return false;
    }
    if new.exists() {
        // Case-insensitive filesystems: legacy and new may be the same dir.
        let same = fs::canonicalize(&legacy).ok() == fs::canonicalize(&new).ok()
            && fs::canonicalize(&legacy).is_ok();
        if !same {
            report.conflicts.push(format!(
                "both `{legacy_name}/` and `{new_name}/` exist; using `{new_name}/` and \
                 leaving `{legacy_name}/` as an ordinary folder"
            ));
        }
        return same;
    }
    match fs::rename(&legacy, &new) {
        Ok(()) => {
            report
                .actions
                .push(format!("renamed {legacy_name}/ to {new_name}/"));
            true
        }
        Err(err) => {
            report.conflicts.push(format!(
                "could not rename {legacy_name}/ to {new_name}/: {err}; left in place"
            ));
            false
        }
    }
}

/// Rewrite `old/…` references in markdown notes (links, embeds, wikilinks
/// and cover/icon frontmatter) to `new/…` after a directory rename, so
/// existing notes keep resolving. Templates are included; other `.mica/`
/// state and `.git/` are not touched.
fn rewrite_markdown_references(
    vault_root: &Path,
    renamed: &[(&str, &str)],
    report: &mut LayoutMigrationReport,
) {
    let mut files = Vec::new();
    collect_markdown_files(vault_root, vault_root, &mut files);
    let templates = vault_root.join(TEMPLATES_DIRECTORY);
    if templates.is_dir() {
        collect_markdown_files(vault_root, &templates, &mut files);
    }
    let mut rewritten = 0usize;
    for path in files {
        let Ok(content) = fs::read_to_string(&path) else {
            continue;
        };
        let depth = path
            .strip_prefix(vault_root)
            .map(|rel| rel.components().count().saturating_sub(1))
            .unwrap_or(0);
        let mut updated = content.clone();
        for (old, new) in renamed {
            for prefix in ["](<", "](", "![[", "[[", "src=\"", "href=\""] {
                updated = updated.replace(
                    &format!("{prefix}{old}/"),
                    &format!("{prefix}{new}/"),
                );
                updated = updated.replace(
                    &format!("{prefix}./{old}/"),
                    &format!("{prefix}./{new}/"),
                );
                if depth > 0 {
                    let ups = "../".repeat(depth);
                    updated = updated.replace(
                        &format!("{prefix}{ups}{old}/"),
                        &format!("{prefix}{ups}{new}/"),
                    );
                }
            }
            for key in ["cover", "icon"] {
                updated = updated.replace(
                    &format!("{key}: {old}/"),
                    &format!("{key}: {new}/"),
                );
                updated = updated.replace(
                    &format!("{key}: \"{old}/"),
                    &format!("{key}: \"{new}/"),
                );
                updated = updated.replace(
                    &format!("{key}: '{old}/"),
                    &format!("{key}: '{new}/"),
                );
            }
        }
        if updated != content {
            match fs::write(&path, &updated) {
                Ok(()) => rewritten += 1,
                Err(err) => report.conflicts.push(format!(
                    "could not rewrite references in {}: {err}",
                    path.strip_prefix(vault_root).unwrap_or(&path).display()
                )),
            }
        }
    }
    if rewritten > 0 {
        report.actions.push(format!(
            "rewrote legacy directory references in {rewritten} note(s)"
        ));
    }
}

fn collect_markdown_files(vault_root: &Path, dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut paths: Vec<PathBuf> = entries.flatten().map(|entry| entry.path()).collect();
    paths.sort();
    for path in paths {
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            let name = path.file_name().and_then(|name| name.to_str());
            if dir == vault_root && matches!(name, Some(".git" | ".mica")) {
                continue;
            }
            collect_markdown_files(vault_root, &path, out);
        } else if meta.is_file()
            && path
                .extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
        {
            out.push(path);
        }
    }
}

/// Drop `[templates]` (once migrated) and rename `attachments.dir` to
/// `attachments.directory`, preserving other keys and comments.
fn rewrite_legacy_config_keys(
    vault_root: &Path,
    keys: &LegacyKeys,
    report: &LayoutMigrationReport,
) -> Result<(), MicaError> {
    let path = config_file_path(vault_root);
    let raw = match fs::read_to_string(&path) {
        Ok(raw) => raw,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(source) => return Err(MicaError::Io { path, source }),
    };
    let mut doc = raw
        .parse::<toml_edit::DocumentMut>()
        .map_err(|err| MicaError::Config {
            path: path.clone(),
            message: err.to_string(),
        })?;
    let mut changed = false;
    let root = doc.as_table_mut();
    let templates_conflict = report
        .conflicts
        .iter()
        .any(|conflict| conflict.contains("template"));
    if keys.templates_source.is_some() && !templates_conflict && root.remove("templates").is_some()
    {
        changed = true;
    }
    if let Some(attachments) = root
        .get_mut("attachments")
        .and_then(toml_edit::Item::as_table_mut)
        && let Some(old) = attachments.remove("dir")
    {
        if !attachments.contains_key("directory") {
            attachments["directory"] = old;
        }
        changed = true;
    }
    if changed {
        write_config_atomically(vault_root, &path, &doc.to_string())?;
    }
    Ok(())
}

fn write_marker(vault_root: &Path) -> Result<(), MicaError> {
    let marker = vault_root.join(LAYOUT_MARKER);
    if let Some(parent) = marker.parent() {
        fs::create_dir_all(parent).map_err(|source| MicaError::Io {
            path: parent.to_path_buf(),
            source,
        })?;
    }
    fs::write(&marker, "2\n").map_err(|source| MicaError::Io {
        path: marker,
        source,
    })
}
