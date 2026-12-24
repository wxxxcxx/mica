//! Batch orphan attachment cleanup.

use super::{
    AttachmentCleanupReport, VaultConfig, VaultIndex, VaultStore, delete_attachment,
    list_orphan_attachments,
};
use crate::error::MicaError;

/// Remove every orphan attachment, returning paths and freed bytes.
pub fn cleanup_orphan_attachments(
    store: &VaultStore,
    index: &VaultIndex,
    config: &VaultConfig,
) -> Result<AttachmentCleanupReport, MicaError> {
    let _lock = store.lock_writes()?;
    let orphans = list_orphan_attachments(store, index, config)?;
    let mut removed = Vec::new();
    let mut freed_bytes = 0u64;
    for item in orphans {
        let report = delete_attachment(store, index, config, &item.path, false)?;
        if report.deleted {
            freed_bytes = freed_bytes.saturating_add(item.size);
            removed.push(report.path);
        }
    }
    Ok(AttachmentCleanupReport {
        removed_count: removed.len(),
        removed,
        freed_bytes,
    })
}
