//! Read-only vault store: markdown scanning, safe reading, hashing and asset checks.

use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use ignore::WalkBuilder;
use ignore::overrides::{Override, OverrideBuilder};

use crate::config::{CONFIG_FILE_NAME, VaultConfig};
use crate::error::MicaError;
use crate::model::{NoteId, NoteTimestamps};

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
}

impl VaultStore {
    /// Create a store rooted at `root`, validating ignore patterns upfront.
    pub fn new(root: impl AsRef<Path>, config: &VaultConfig) -> Result<Self, MicaError> {
        let requested = root.as_ref();
        let root = fs::canonicalize(requested).map_err(|source| MicaError::Io {
            path: requested.to_path_buf(),
            source,
        })?;
        let store = Self {
            root,
            extra_ignores: config.ignore.clone(),
        };
        store.build_overrides()?;
        Ok(store)
    }

    /// Canonical vault root.
    pub fn root(&self) -> &Path {
        &self.root
    }

    fn build_overrides(&self) -> Result<Override, MicaError> {
        let config_path = self.root.join(CONFIG_FILE_NAME);
        let mut builder = OverrideBuilder::new(&self.root);
        for pattern in &self.extra_ignores {
            builder
                .add(&format!("!{pattern}"))
                .map_err(|err| MicaError::Config {
                    path: config_path.clone(),
                    message: format!("invalid ignore pattern `{pattern}`: {err}"),
                })?;
        }
        builder.build().map_err(|err| MicaError::Config {
            path: config_path,
            message: format!("invalid ignore configuration: {err}"),
        })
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
            if let Some(scanned) = self.scanned_file(entry.path()) {
                files.push(scanned);
            }
        }
        files.sort_by(|left, right| left.id.cmp(&right.id));
        Ok(files)
    }

    fn walk_error(&self, err: ignore::Error) -> MicaError {
        let source = err
            .into_io_error()
            .unwrap_or_else(|| std::io::Error::other("vault walk failed"));
        MicaError::Io {
            path: self.root.clone(),
            source,
        }
    }

    fn scanned_file(&self, path: &Path) -> Option<ScannedFile> {
        let canonical = fs::canonicalize(path).ok()?;
        if !canonical.starts_with(&self.root) {
            return None;
        }
        let metadata = fs::metadata(&canonical).ok()?;
        if !metadata.is_file() {
            return None;
        }
        let relative = path.strip_prefix(&self.root).ok()?;
        let id = NoteId::new(relative.to_str()?).ok()?;
        let modified = metadata.modified().ok();
        let created = metadata.created().ok();
        let timestamps = NoteTimestamps {
            created: created.map(system_time_to_iso8601),
            updated: modified.map(system_time_to_iso8601),
        };
        Some(ScannedFile {
            id,
            abs_path: canonical,
            mtime_ns: modified.map(system_time_to_nanos).unwrap_or(0),
            size: metadata.len(),
            timestamps,
        })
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
    path.extension()
        .and_then(OsStr::to_str)
        .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
}

fn system_time_to_nanos(time: SystemTime) -> i64 {
    match time.duration_since(UNIX_EPOCH) {
        Ok(duration) => i64::try_from(duration.as_nanos()).unwrap_or(i64::MAX),
        Err(err) => -i64::try_from(err.duration().as_nanos()).unwrap_or(i64::MAX),
    }
}

fn system_time_to_iso8601(time: SystemTime) -> String {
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
