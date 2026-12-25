//! Read-only vault store: markdown scanning, safe reading, hashing and asset checks.

use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use ignore::WalkBuilder;
use ignore::overrides::{Override, OverrideBuilder};

use crate::config::{
    CONFIG_FILE_NAME, TEMPLATES_DIRECTORY, VaultConfig, validate_attachments_directory,
    validate_inbox_directory, validate_special_dir_layout,
};
use crate::error::MicaError;
use crate::model::{NoteId, NoteTimestamps};

mod lock;
mod special;
mod txn;
pub mod watcher;
mod write;

pub(crate) use lock::lock_vault_root;
pub(crate) use txn::{MoveOp, NoteWrite};

pub use watcher::{VaultWatchEvent, VaultWatcher};

/// Directory names that are never scanned, regardless of ignore configuration.
const HARD_IGNORED_DIRS: [&str; 4] = [".git", ".mica", "node_modules", "target"];

/// A markdown file discovered during a vault scan.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScannedFile {
    pub id: NoteId,
    pub abs_path: PathBuf,
    pub mtime_ns: i64,
    pub size: u64,
    pub timestamps: NoteTimestamps,
}

/// Read-only access to a vault directory.
#[derive(Debug, Clone)]
pub struct VaultStore {
    root: PathBuf,
    extra_ignores: Vec<String>,
    inbox_directory: String,
    attachments_directory: String,
}

impl VaultStore {
    /// Create a store rooted at `root`, validating ignore patterns upfront.
    pub fn new(root: impl AsRef<Path>, config: &VaultConfig) -> Result<Self, MicaError> {
        let requested = root.as_ref();
        let root = fs::canonicalize(requested).map_err(|source| MicaError::Io {
            path: requested.to_path_buf(),
            source,
        })?;
        validate_inbox_directory(&config.inbox.directory)?;
        validate_attachments_directory(&config.attachments.directory)?;
        validate_special_dir_layout(
            &root,
            &config.inbox.directory,
            &config.attachments.directory,
        )?;
        let store = Self {
            root,
            extra_ignores: config.ignore.clone(),
            inbox_directory: config.inbox.normalized_directory(),
            attachments_directory: config.attachments.normalized_directory(),
        };
        store.build_overrides()?;
        Ok(store)
    }

    /// Canonical vault root.
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Normalized vault-relative attachments directory (no leading/trailing slash).
    pub fn attachments_directory(&self) -> &str {
        &self.attachments_directory
    }

    /// Normalized vault-relative inbox directory (no leading/trailing slash).
    pub fn inbox_directory(&self) -> &str {
        &self.inbox_directory
    }

    /// Templates always live in `.mica/templates` (hidden, never indexed).
    pub fn templates_directory(&self) -> &'static str {
        TEMPLATES_DIRECTORY
    }

    /// Whether a note id lies inside the fixed templates directory.
    pub(crate) fn is_template_id(&self, id: &NoteId) -> bool {
        self.is_template_rel(Path::new(id.as_str()))
    }

    /// Whether a vault-relative path lies inside the templates directory.
    pub(crate) fn is_template_rel(&self, rel: &Path) -> bool {
        let Some(text) = rel.to_str() else {
            return false;
        };
        let normalized = text.replace('\\', "/");
        normalized == TEMPLATES_DIRECTORY
            || normalized.starts_with(&format!("{TEMPLATES_DIRECTORY}/"))
    }

    fn build_overrides(&self) -> Result<Override, MicaError> {
        let mut builder = OverrideBuilder::new(&self.root);
        for pattern in &self.extra_ignores {
            builder.add(&format!("!{pattern}")).map_err(|err| {
                self.config_error(format!("invalid ignore pattern `{pattern}`: {err}"))
            })?;
        }
        builder
            .build()
            .map_err(|err| self.config_error(format!("invalid ignore configuration: {err}")))
    }

    /// Whether a vault-relative path or any ancestor directory matches configured ignores.
    pub(crate) fn is_ignored_rel(&self, rel: &Path) -> bool {
        let Ok(overrides) = self.build_overrides() else {
            return false;
        };
        let components: Vec<_> = rel.components().collect();
        let mut prefix = PathBuf::new();
        for (index, component) in components.iter().enumerate() {
            prefix.push(component);
            let is_dir = index + 1 < components.len();
            if overrides
                .matched(self.root.join(&prefix), is_dir)
                .is_ignore()
            {
                return true;
            }
        }
        false
    }

    fn config_error(&self, message: String) -> MicaError {
        MicaError::Config {
            path: self.root.join(CONFIG_FILE_NAME),
            message,
        }
    }

    /// Scan the vault for markdown files, sorted by note id.
    pub fn scan_markdown(&self) -> Result<Vec<ScannedFile>, MicaError> {
        let overrides = self.build_overrides()?;
        let mut builder = WalkBuilder::new(&self.root);
        builder
            .hidden(true)
            .git_ignore(true)
            .git_global(false)
            .git_exclude(false)
            .require_git(false)
            .overrides(overrides)
            .filter_entry(|entry| entry.depth() == 0 || !is_hard_ignored(entry.file_name()));

        let mut files = Vec::new();
        for result in builder.build() {
            let entry = result.map_err(|err| self.walk_error(err))?;
            if !entry_is_candidate(entry.path(), entry.file_type()) {
                continue;
            }
            if let Ok(relative) = entry.path().strip_prefix(&self.root)
                && self.is_template_rel(relative)
            {
                continue;
            }
            if let Some(scanned) = self.scanned_file(entry.path())? {
                files.push(scanned);
            }
        }
        files.sort_by(|left, right| left.id.cmp(&right.id));
        Ok(files)
    }

    fn walk_error(&self, err: ignore::Error) -> MicaError {
        let path = error_path(&err).unwrap_or_else(|| self.root.clone());
        let source = err
            .into_io_error()
            .unwrap_or_else(|| std::io::Error::other("vault walk failed"));
        MicaError::Io { path, source }
    }

    /// Build a [`ScannedFile`] for a candidate path.
    ///
    /// Returns `None` for paths that resolve outside the vault (for example an
    /// escaping symlink), so external files are never exposed.
    fn scanned_file(&self, path: &Path) -> Result<Option<ScannedFile>, MicaError> {
        let Some(canonical) = fs::canonicalize(path).ok() else {
            return Ok(None);
        };
        if !canonical.starts_with(&self.root) {
            return Ok(None);
        }
        let Ok(metadata) = fs::metadata(&canonical) else {
            return Ok(None);
        };
        if !metadata.is_file() {
            return Ok(None);
        }
        let Ok(relative) = path.strip_prefix(&self.root) else {
            return Ok(None);
        };
        let Some(id) = relative.to_str().and_then(|raw| NoteId::new(raw).ok()) else {
            return Ok(None);
        };
        let modified = metadata.modified().map_err(|source| MicaError::Io {
            path: canonical.clone(),
            source,
        })?;
        let created = metadata.created().ok();
        let timestamps = NoteTimestamps {
            created: created.map(system_time_to_iso8601),
            updated: Some(system_time_to_iso8601(modified)),
        };
        Ok(Some(ScannedFile {
            id,
            abs_path: canonical,
            mtime_ns: system_time_to_nanos(modified),
            size: metadata.len(),
            timestamps,
        }))
    }

    /// Read a note as UTF-8 and return `(content, blake3_hex)`.
    pub fn read_note(&self, id: &NoteId) -> Result<(String, String), MicaError> {
        let path = self.root.join(id.as_str());
        let canonical = fs::canonicalize(&path).map_err(|source| MicaError::Io {
            path: path.clone(),
            source,
        })?;
        if !canonical.starts_with(&self.root) {
            return Err(MicaError::PathOutsideVault(canonical));
        }
        let content = fs::read_to_string(&canonical).map_err(|source| MicaError::Io {
            path: canonical,
            source,
        })?;
        let hash = Self::hash_content(&content);
        Ok((content, hash))
    }

    /// Stat a single note by id using the same canonicalization and timestamp rules as scanning.
    pub(crate) fn stat_note(&self, id: &NoteId) -> Result<ScannedFile, MicaError> {
        let path = self.root.join(id.as_str());
        match self.scanned_file(&path)? {
            Some(file) => Ok(file),
            None => Err(MicaError::Io {
                path,
                source: std::io::Error::new(std::io::ErrorKind::NotFound, "note not found"),
            }),
        }
    }

    /// Read an existing note's content, mapping a missing file to `NoteNotFound`.
    pub(crate) fn read_existing_note(&self, id: &NoteId) -> Result<String, MicaError> {
        match self.read_note(id) {
            Ok((content, _)) => Ok(content),
            Err(MicaError::Io { source, .. }) if source.kind() == std::io::ErrorKind::NotFound => {
                Err(MicaError::NoteNotFound(id.clone()))
            }
            Err(err) => Err(err),
        }
    }

    /// Deterministic blake3 hex digest of note content.
    pub fn hash_content(content: &str) -> String {
        blake3::hash(content.as_bytes()).to_hex().to_string()
    }

    /// Whether `target` resolves to an existing file inside the vault.
    ///
    /// Relative targets are tried against the source note's directory first,
    /// then against the vault root.
    pub fn asset_exists(&self, source: &NoteId, target: &str) -> bool {
        let normalized = target.replace('\\', "/");
        let parent = source.parent_dir();
        let mut candidates = Vec::with_capacity(2);
        if parent.is_empty() {
            candidates.push(self.root.join(&normalized));
        } else {
            candidates.push(self.root.join(parent).join(&normalized));
            candidates.push(self.root.join(&normalized));
        }
        candidates
            .iter()
            .any(|candidate| self.is_vault_file(candidate))
    }

    fn is_vault_file(&self, path: &Path) -> bool {
        let Ok(canonical) = fs::canonicalize(path) else {
            return false;
        };
        canonical.starts_with(&self.root) && canonical.is_file()
    }
}

/// Whether any path segment is a hard-ignored or hidden name.
pub(crate) fn has_ignored_segment(rel: &Path) -> bool {
    rel.components().any(|component| match component {
        std::path::Component::Normal(name) => is_hard_ignored(name),
        _ => false,
    })
}

/// Whether a path has a case-insensitive `.md` extension.
pub(crate) fn is_markdown_path(path: &Path) -> bool {
    path.extension()
        .and_then(OsStr::to_str)
        .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
}

fn is_hard_ignored(name: &OsStr) -> bool {
    if name.as_encoded_bytes().starts_with(b".") {
        return true;
    }
    let Some(text) = name.to_str() else {
        return false;
    };
    HARD_IGNORED_DIRS.contains(&text)
}

fn entry_is_candidate(path: &Path, file_type: Option<fs::FileType>) -> bool {
    if file_type.is_some_and(|kind| kind.is_dir()) {
        return false;
    }
    is_markdown_path(path)
}

fn error_path(err: &ignore::Error) -> Option<PathBuf> {
    match err {
        ignore::Error::WithPath { path, .. } => Some(path.clone()),
        ignore::Error::WithLineNumber { err, .. } | ignore::Error::WithDepth { err, .. } => {
            error_path(err)
        }
        ignore::Error::Partial(errs) => errs.iter().find_map(error_path),
        ignore::Error::Loop { child, .. } => Some(child.clone()),
        _ => None,
    }
}

pub(crate) fn system_time_to_nanos(time: SystemTime) -> i64 {
    match time.duration_since(UNIX_EPOCH) {
        Ok(duration) => i64::try_from(duration.as_nanos()).unwrap_or(i64::MAX),
        Err(err) => -i64::try_from(err.duration().as_nanos()).unwrap_or(i64::MAX),
    }
}

pub fn system_time_to_iso8601(time: SystemTime) -> String {
    let (days, seconds_of_day) = match time.duration_since(UNIX_EPOCH) {
        Ok(duration) => {
            let secs = i64::try_from(duration.as_secs()).unwrap_or(i64::MAX);
            (secs.div_euclid(86_400), secs.rem_euclid(86_400))
        }
        Err(err) => {
            let secs = i64::try_from(err.duration().as_secs()).unwrap_or(i64::MAX);
            let negative = -secs;
            (negative.div_euclid(86_400), negative.rem_euclid(86_400))
        }
    };
    let (year, month, day) = civil_from_days(days);
    let hour = seconds_of_day / 3600;
    let minute = (seconds_of_day % 3600) / 60;
    let second = seconds_of_day % 60;
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}Z")
}

/// Convert days since the Unix epoch to a proleptic Gregorian (year, month, day).
fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if month <= 2 { year + 1 } else { year };
    (year, month, day)
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, UNIX_EPOCH};

    use std::path::Path;

    use tempfile::TempDir;

    use crate::config::VaultConfig;

    use super::{VaultStore, civil_from_days, system_time_to_iso8601};

    #[test]
    fn is_ignored_rel_checks_ancestor_dirs_and_leaf_globs() {
        let dir = TempDir::new().unwrap();
        let config = VaultConfig {
            ignore: vec!["drafts".to_owned(), "*.draft.md".to_owned()],
            ..VaultConfig::default()
        };
        let store = VaultStore::new(dir.path(), &config).unwrap();
        assert!(store.is_ignored_rel(Path::new("drafts/secret.md")));
        assert!(store.is_ignored_rel(Path::new("nested/drafts/secret.md")));
        assert!(store.is_ignored_rel(Path::new("notes/entry.draft.md")));
        assert!(!store.is_ignored_rel(Path::new("notes/entry.md")));
    }

    #[test]
    fn civil_from_days_matches_known_dates() {
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        assert_eq!(civil_from_days(19_782), (2024, 2, 29));
        assert_eq!(civil_from_days(-1), (1969, 12, 31));
    }

    #[test]
    fn iso8601_conversion_handles_epoch_and_pre_epoch() {
        assert_eq!(system_time_to_iso8601(UNIX_EPOCH), "1970-01-01T00:00:00Z");
        assert_eq!(
            system_time_to_iso8601(UNIX_EPOCH + Duration::from_secs(1_709_210_096)),
            "2024-02-29T12:34:56Z"
        );
        assert_eq!(
            system_time_to_iso8601(UNIX_EPOCH - Duration::from_secs(1)),
            "1969-12-31T23:59:59Z"
        );
    }
}
