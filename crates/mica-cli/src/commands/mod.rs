//! Subcommand implementations for the mica CLI.

pub mod activity;
pub mod attachments;
pub mod audit;
pub mod backlinks;
pub mod capture;
pub mod config;
pub mod edit;
pub mod folder;
pub mod graph;
pub mod history;
pub mod inbox;
pub mod index;
pub mod mentions;
pub mod mv;
pub mod new;
pub mod notes;
pub mod parse;
pub mod reindex;
pub mod remote;
pub mod rename;
pub mod search;
pub mod tags;
pub mod tasks;
pub mod template;
pub mod trash;

use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::time::{Duration, SystemTime};

use mica_core::{
    AUTO_COMMIT_DEBOUNCE_SECS, ConfigOverrides, MicaError, NoteId, SyncReport, TemplateDateTime,
    VaultConfig, VaultIndex, VaultStore, format_date, local_tz_offset_minutes, parse_utc_iso,
    resolve_vault_config_from_env, run_due_auto_commit,
};

/// Process exit-code category for a [`CommandError`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorKind {
    /// Generic or internal failure (exit 1).
    Generic,
    /// Usage or argument-combination error, including remote HTTP 400 (exit 2).
    Usage,
    /// Requested resource does not exist, including remote HTTP 404 (exit 3).
    NotFound,
    /// Existing-resource conflict or stale CAS hash, including remote HTTP 409 (exit 4).
    Conflict,
    /// Authentication or authorization failure, including remote HTTP 401/403 (exit 5).
    Auth,
    /// Network failure, unreachable server or remote HTTP 5xx (exit 6).
    Unavailable,
}

impl ErrorKind {
    /// Map this category to the documented process exit code.
    pub fn exit_code(self) -> u8 {
        match self {
            Self::Generic => 1,
            Self::Usage => 2,
            Self::NotFound => 3,
            Self::Conflict => 4,
            Self::Auth => 5,
            Self::Unavailable => 6,
        }
    }
}

/// Error raised by a subcommand, mapped to a process exit code.
#[derive(Debug)]
pub struct CommandError {
    message: String,
    kind: ErrorKind,
}

impl CommandError {
    /// Build a generic runtime failure (exit 1).
    pub fn failure(message: impl Into<String>) -> Self {
        Self::with_kind(ErrorKind::Generic, message)
    }

    /// Build an error with an explicit exit-code category.
    pub fn with_kind(kind: ErrorKind, message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            kind,
        }
    }

    /// Build a usage or argument-combination failure (exit 2).
    pub fn usage(message: impl Into<String>) -> Self {
        Self::with_kind(ErrorKind::Usage, message)
    }

    /// Build a not-found failure (exit 3).
    pub fn not_found(message: impl Into<String>) -> Self {
        Self::with_kind(ErrorKind::NotFound, message)
    }

    /// Build a conflict failure (exit 4).
    pub fn conflict(message: impl Into<String>) -> Self {
        Self::with_kind(ErrorKind::Conflict, message)
    }

    /// Build an authentication failure (exit 5).
    pub fn auth(message: impl Into<String>) -> Self {
        Self::with_kind(ErrorKind::Auth, message)
    }

    /// Build an unavailable network/service failure (exit 6).
    pub fn unavailable(message: impl Into<String>) -> Self {
        Self::with_kind(ErrorKind::Unavailable, message)
    }

    /// Human-readable error message.
    pub fn message(&self) -> &str {
        &self.message
    }

    /// Process exit code of this error.
    pub fn exit_code(&self) -> u8 {
        self.kind.exit_code()
    }

    /// Build a command error from a core error using the same category mapping as the server.
    pub fn from_core(err: MicaError) -> Self {
        let kind = match &err {
            MicaError::NoteNotFound(_)
            | MicaError::FolderNotFound(_)
            | MicaError::TrashEntryNotFound(_)
            | MicaError::AttachmentNotFound(_)
            | MicaError::TemplateNotFound(_) => ErrorKind::NotFound,
            MicaError::NoteAlreadyExists(_)
            | MicaError::FolderAlreadyExists(_)
            | MicaError::AmbiguousRename { .. }
            | MicaError::ConfigConflict(_)
            | MicaError::TrashRestoreConflict { .. }
            | MicaError::AttachmentInUse { .. }
            | MicaError::ContentHashMismatch { .. } => ErrorKind::Conflict,
            MicaError::InvalidNoteId(_)
            | MicaError::MalformedFrontmatter { .. }
            | MicaError::InvalidOperation(_)
            | MicaError::PathOutsideVault(_)
            | MicaError::InternalPathSymlink(_) => ErrorKind::Usage,
            MicaError::Io { .. }
            | MicaError::Config { .. }
            | MicaError::Index(_)
            | MicaError::Watch(_) => ErrorKind::Generic,
        };
        Self::with_kind(kind, err.to_string())
    }
}

/// Report a subcommand outcome to stderr and map it to an exit code.
pub fn finish(result: Result<(), CommandError>) -> ExitCode {
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("mica: {}", err.message());
            ExitCode::from(err.exit_code())
        }
    }
}

/// Map a core error into a runtime command failure with the matching exit-code category.
pub fn fail_core<T>(result: Result<T, MicaError>) -> Result<T, CommandError> {
    result.map_err(CommandError::from_core)
}

/// Serialize a value as pretty JSON or map the failure to a command error.
pub fn to_json<T: serde::Serialize>(value: &T) -> Result<String, CommandError> {
    serde_json::to_string_pretty(value)
        .map_err(|err| CommandError::failure(format!("cannot serialize output: {err}")))
}

/// Print a serialized JSON document on stdout.
pub fn print_json(rendered: &str) {
    println!("{rendered}");
}

/// Print a human-readable one-line summary of an index sync report.
pub fn print_sync_report(report: &SyncReport) {
    println!(
        "index: added={} updated={} unchanged={} removed={} rebuilt={} \
         links_recomputed={} duration_ms={}",
        report.added,
        report.updated,
        report.unchanged,
        report.removed,
        report.rebuilt,
        report.links_recomputed,
        report.duration_ms,
    );
}

/// Load vault config and open the store and index rooted at `dir`.
pub fn open_vault(dir: &Path) -> Result<(VaultStore, VaultIndex), CommandError> {
    let (_, store, index) = open_vault_with_config(dir)?;
    Ok((store, index))
}

/// Load vault config alongside the store and index rooted at `dir`.
pub fn open_vault_with_config(
    dir: &Path,
) -> Result<(VaultConfig, VaultStore, VaultIndex), CommandError> {
    let (config, store) = load_config_and_store(dir)?;
    let index = fail_core(VaultIndex::new(config.search.tokenizer))?;
    Ok((config, store, index))
}

/// Open a vault for a mutating command and flush any due debounced auto-commit.
pub fn open_vault_with_config_for_write(
    dir: &Path,
) -> Result<(VaultConfig, VaultStore, VaultIndex), CommandError> {
    let (config, store) = load_config_and_store_for_write(dir)?;
    let index = fail_core(VaultIndex::new(config.search.tokenizer))?;
    Ok((config, store, index))
}

/// Open a vault for a mutating command and flush any due debounced auto-commit.
pub fn open_vault_for_write(dir: &Path) -> Result<(VaultStore, VaultIndex), CommandError> {
    let (_, store, index) = open_vault_with_config_for_write(dir)?;
    Ok((store, index))
}

pub(crate) fn load_config_and_store(dir: &Path) -> Result<(VaultConfig, VaultStore), CommandError> {
    let (config, _) = fail_core(resolve_vault_config_from_env(
        dir,
        &ConfigOverrides::default(),
    ))?;
    let store = fail_core(VaultStore::new(dir, &config))?;
    Ok((config, store))
}

/// Read-only commands call this only if they intentionally write to the vault.
pub(crate) fn load_config_and_store_for_write(
    dir: &Path,
) -> Result<(VaultConfig, VaultStore), CommandError> {
    let (config, store) = load_config_and_store(dir)?;
    let _ = run_due_auto_commit(
        store.root(),
        &config,
        Duration::from_secs(AUTO_COMMIT_DEBOUNCE_SECS),
        SystemTime::now(),
    );
    Ok((config, store))
}

/// Render a stored UTC ISO timestamp in the system display time zone for human CLI output.
pub fn display_timestamp(raw: &str) -> String {
    let Some(time) = parse_utc_iso(raw) else {
        return raw.to_owned();
    };
    let dt = TemplateDateTime::from_system_time_offset(time, local_tz_offset_minutes());
    format_date(dt, "YYYY-MM-DD HH:mm:ss")
}

/// Open the vault at `dir`, build the index, and hand both to `f`.
pub fn with_synced_vault<T>(
    dir: &Path,
    f: impl FnOnce(&VaultStore, &VaultIndex) -> Result<T, CommandError>,
) -> Result<T, CommandError> {
    let (config, store) = load_config_and_store(dir)?;
    let (index, _) = fail_core(VaultIndex::build(&store, config.search.tokenizer))?;
    f(&store, &index)
}

/// Parse a CLI note id argument, requiring a `.md` suffix.
pub fn parse_note_id(raw: &str) -> Result<NoteId, CommandError> {
    let id = fail_core(NoteId::new(raw.to_string()))?;
    if !id.as_str().to_ascii_lowercase().ends_with(".md") {
        return Err(CommandError::usage(format!(
            "note id must end with .md: {}",
            id.as_str()
        )));
    }
    Ok(id)
}

/// Resolve an optional CLI directory argument, defaulting to the current directory.
pub fn dir_or_current(dir: Option<PathBuf>) -> PathBuf {
    dir.unwrap_or_else(|| PathBuf::from("."))
}

#[cfg(test)]
#[path = "mod_tests.rs"]
mod tests;
