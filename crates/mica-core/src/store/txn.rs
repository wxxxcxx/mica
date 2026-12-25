//! Multi-file write transactions with staged temp files and rollback on failure.

use std::fs;
use std::path::PathBuf;

use super::VaultStore;
use super::write::{existing_mtime, sync_dir, write_temp};
use crate::error::MicaError;
use crate::model::NoteId;

/// One note write staged inside a transaction.
pub(crate) struct NoteWrite {
    pub(crate) id: NoteId,
    pub(crate) content: String,
    pub(crate) create_only: bool,
    pub(crate) expected_hash: Option<String>,
}

/// Optional move executed as part of a multi-file transaction.
pub(crate) enum MoveOp {
    Note { from: NoteId, to: NoteId },
    Folder { from: String, to: String },
}

struct Backup {
    dest: PathBuf,
    original: Option<(Vec<u8>, fs::Permissions)>,
}

fn io_error(path: impl Into<PathBuf>, source: std::io::Error) -> MicaError {
    MicaError::Io {
        path: path.into(),
        source,
    }
}

impl VaultStore {
    /// Move an entry and write multiple notes as one rollback-capable transaction.
    ///
    /// All new contents are written to same-directory temp files and fsynced before
    /// any target is replaced. If any commit step fails, committed files are restored
    /// from their original bytes and an optional move is undone.
    pub(crate) fn commit_transaction(
        &self,
        move_op: Option<&MoveOp>,
        writes: Vec<NoteWrite>,
    ) -> Result<(), MicaError> {
        let _lock = self.lock_writes()?;
        if let Some(op) = move_op {
            self.apply_move(op)?;
        }
        let result = self.commit_writes_after_move(&writes);
        if result.is_err()
            && let Some(op) = move_op
            && let Err(undo_err) = self.undo_move(op)
        {
            let original = result.err().map(|err| err.to_string()).unwrap_or_default();
            return Err(MicaError::InvalidOperation(format!(
                "transaction failed: {original}; rollback of move failed: {undo_err}"
            )));
        }
        if result.is_ok() {
            let _ = crate::history::notify_vault_write(&self.root);
        }
        result
    }

    fn apply_move(&self, op: &MoveOp) -> Result<(), MicaError> {
        match op {
            MoveOp::Note { from, to } => self.move_note(from, to).map(|_| ()),
            MoveOp::Folder { from, to } => self.move_folder_raw(from, to).map(|_| ()),
        }
    }

    fn undo_move(&self, op: &MoveOp) -> Result<(), MicaError> {
        match op {
            MoveOp::Note { from, to } => self.move_note(to, from).map(|_| ()),
            MoveOp::Folder { from, to } => self.move_folder_raw(to, from).map(|_| ()),
        }
    }

    fn commit_writes_after_move(&self, writes: &[NoteWrite]) -> Result<(), MicaError> {
        for write in writes {
            let Some(expected) = &write.expected_hash else {
                continue;
            };
            let dest = self.resolve_write_path(&write.id)?;
            let current = match fs::read_to_string(&dest) {
                Ok(content) => VaultStore::hash_content(&content),
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => String::new(),
                Err(source) => return Err(io_error(&dest, source)),
            };
            if !current.eq_ignore_ascii_case(expected.trim()) {
                return Err(MicaError::ContentHashMismatch { current });
            }
        }
        let mut prepared = Vec::with_capacity(writes.len());
        for write in writes {
            let dest = self.resolve_write_path(&write.id)?;
            if write.create_only && dest.exists() {
                return Err(MicaError::NoteAlreadyExists(write.id.clone()));
            }
            let parent = Self::prepare_parent_dir(&dest)?;
            let temp = write_temp(
                &parent,
                write.content.as_bytes(),
                existing_mtime(&dest),
                Some(&dest),
            )?;
            prepared.push((dest, temp));
        }

        let mut backups: Vec<Backup> = Vec::with_capacity(prepared.len());
        let mut committed = 0usize;
        for (index, (dest, temp)) in prepared.into_iter().enumerate() {
            let original = match snapshot(&dest) {
                Ok(snapshot) => snapshot,
                Err(err) => {
                    let rollback = restore_committed(&backups, committed);
                    return combine_error(err, rollback);
                }
            };
            backups.push(Backup {
                dest: dest.clone(),
                original,
            });
            if let Err(err) = temp.persist(&dest) {
                let rollback = restore_committed(&backups, committed);
                return combine_error(io_error(&dest, err.error), rollback);
            }
            committed = index + 1;
            if let Some(parent) = dest.parent()
                && let Err(err) = sync_dir(parent)
            {
                let rollback = restore_committed(&backups, committed);
                return combine_error(err, rollback);
            }
        }
        Ok(())
    }
}

fn snapshot(dest: &PathBuf) -> Result<Option<(Vec<u8>, fs::Permissions)>, MicaError> {
    match fs::read(dest) {
        Ok(bytes) => {
            let meta = fs::metadata(dest).map_err(|source| io_error(dest, source))?;
            Ok(Some((bytes, meta.permissions())))
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(source) => Err(io_error(dest, source)),
    }
}

fn restore_committed(backups: &[Backup], committed: usize) -> Result<(), MicaError> {
    let mut first_error = None;
    for backup in backups.iter().take(committed).rev() {
        let result = match &backup.original {
            Some((bytes, permissions)) => restore_file(&backup.dest, bytes, permissions),
            None => remove_if_exists(&backup.dest),
        };
        if let Err(err) = result
            && first_error.is_none()
        {
            first_error = Some(err);
        }
    }
    match first_error {
        Some(err) => Err(err),
        None => Ok(()),
    }
}

fn restore_file(
    dest: &PathBuf,
    bytes: &[u8],
    permissions: &fs::Permissions,
) -> Result<(), MicaError> {
    let parent = dest
        .parent()
        .ok_or_else(|| MicaError::InvalidOperation(format!("path has no parent: {dest:?}")))?;
    let temp = write_temp(parent, bytes, existing_mtime(dest), None)?;
    fs::set_permissions(temp.path(), permissions.clone())
        .map_err(|source| io_error(temp.path(), source))?;
    temp.persist(dest)
        .map_err(|err| io_error(dest, err.error))?;
    sync_dir(parent)
}

fn remove_if_exists(dest: &PathBuf) -> Result<(), MicaError> {
    match fs::remove_file(dest) {
        Ok(()) => {
            if let Some(parent) = dest.parent() {
                sync_dir(parent)?;
            }
            Ok(())
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(source) => Err(io_error(dest, source)),
    }
}

fn combine_error(error: MicaError, rollback: Result<(), MicaError>) -> Result<(), MicaError> {
    match rollback {
        Ok(()) => Err(error),
        Err(rollback_err) => Err(MicaError::InvalidOperation(format!(
            "{error}; rollback failed: {rollback_err}"
        ))),
    }
}

#[cfg(test)]
#[path = "txn_tests.rs"]
mod txn_tests;
