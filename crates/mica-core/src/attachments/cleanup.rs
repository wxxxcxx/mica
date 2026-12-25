//! Batch orphan attachment cleanup.

use std::path::Path;

use super::paths::{normalized_attachments_directory, resolve_attachment_target};
use super::{
    AttachmentCleanupReport, VaultConfig, VaultIndex, VaultStore, delete_attachment_with_index,
    fresh_ready_index, list_orphan_attachments,
};
use crate::error::MicaError;

/// Remove every orphan attachment, returning paths and freed bytes.
pub fn cleanup_orphan_attachments(
    store: &VaultStore,
    index: &VaultIndex,
    config: &VaultConfig,
) -> Result<AttachmentCleanupReport, MicaError> {
    let _lock = store.lock_writes()?;
    let fresh = fresh_ready_index(store, index)?;
    let dir = normalized_attachments_directory(config)?;
    let orphans = list_orphan_attachments(store, &fresh, config)?;
    let mut removed = Vec::new();
    let mut freed_bytes = 0u64;
    for item in orphans {
        let lower = item.path.to_ascii_lowercase();
        if lower.ends_with(".md") || store.is_template_rel(Path::new(&item.path)) {
            continue;
        }
        resolve_attachment_target(store, &dir, &item.path)?;
        let report = delete_attachment_with_index(store, &fresh, config, &item.path, false)?;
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
