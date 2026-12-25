//! Vault-wide cross-process write lock backed by a lock file in `.mica/`.

use std::cell::RefCell;
use std::collections::BTreeSet;
use std::fs::{self, File, OpenOptions, TryLockError};
use std::path::{Path, PathBuf};
use std::thread;
use std::time::{Duration, Instant};

use crate::error::MicaError;

const WRITE_LOCK_TIMEOUT: Duration = Duration::from_secs(5);
const WRITE_LOCK_POLL: Duration = Duration::from_millis(20);
const WRITE_LOCK_REL: &str = ".mica/write.lock";

thread_local! {
    static HELD_LOCKS: RefCell<BTreeSet<PathBuf>> = const { RefCell::new(BTreeSet::new()) };
}

/// Guard holding the vault write lock; dropping it releases the OS file lock.
#[derive(Debug)]
pub(crate) struct VaultWriteLock {
    root: PathBuf,
    owned: bool,
    _file: Option<File>,
}

impl Drop for VaultWriteLock {
    fn drop(&mut self) {
        if self.owned {
            HELD_LOCKS.with(|held| {
                held.borrow_mut().remove(&self.root);
            });
        }
    }
}

/// Acquire the vault write lock with the default timeout.
pub(crate) fn lock_vault_root(root: &Path) -> Result<VaultWriteLock, MicaError> {
    lock_vault_root_with_timeout(root, WRITE_LOCK_TIMEOUT)
}

pub(crate) fn lock_vault_root_with_timeout(
    root: &Path,
    timeout: Duration,
) -> Result<VaultWriteLock, MicaError> {
    let lock_path = crate::internal::internal_file_path(root, WRITE_LOCK_REL)?;
    let lock_dir = lock_path
        .parent()
        .ok_or_else(|| MicaError::InvalidOperation("invalid write lock path".to_owned()))?;
    let canonical = lock_dir
        .parent()
        .ok_or_else(|| MicaError::InvalidOperation("invalid write lock path".to_owned()))?
        .to_path_buf();
    let already_held = HELD_LOCKS.with(|held| held.borrow().contains(&canonical));
    if already_held {
        return Ok(VaultWriteLock {
            root: canonical,
            owned: false,
            _file: None,
        });
    }
    fs::create_dir_all(lock_dir).map_err(|source| MicaError::Io {
        path: lock_dir.to_path_buf(),
        source,
    })?;
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(&lock_path)
        .map_err(|source| MicaError::Io {
            path: lock_path.clone(),
            source,
        })?;
    let deadline = Instant::now() + timeout;
    loop {
        match file.try_lock() {
            Ok(()) => {
                HELD_LOCKS.with(|held| {
                    held.borrow_mut().insert(canonical.clone());
                });
                return Ok(VaultWriteLock {
                    root: canonical,
                    owned: true,
                    _file: Some(file),
                });
            }
            Err(TryLockError::WouldBlock) => {
                if Instant::now() >= deadline {
                    return Err(MicaError::InvalidOperation(format!(
                        "timed out waiting for vault write lock {} after {}ms; another writer is active",
                        lock_path.display(),
                        timeout.as_millis()
                    )));
                }
                thread::sleep(
                    WRITE_LOCK_POLL.min(deadline.saturating_duration_since(Instant::now())),
                );
            }
            Err(TryLockError::Error(source)) => {
                return Err(MicaError::Io {
                    path: lock_path,
                    source,
                });
            }
        }
    }
}

impl super::VaultStore {
    /// Acquire the vault-wide write lock (reentrant on the same thread).
    pub(crate) fn lock_writes(&self) -> Result<VaultWriteLock, MicaError> {
        lock_vault_root(&self.root)
    }
}

#[cfg(test)]
#[path = "lock_tests.rs"]
mod lock_tests;
