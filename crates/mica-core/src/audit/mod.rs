//! Index-backed vault audit engine.

use serde::{Deserialize, Serialize};

use crate::error::{Diagnostic, MicaError};
use crate::index::{FileDiagnostic, VaultIndex};
use crate::model::{NoteId, Span};
use crate::resolve::LinkResolution;
use crate::store::VaultStore;

const EXTERNAL_URL_PREFIXES: [&str; 4] = ["http://", "https://", "data:", "mailto:"];

/// A link whose target could not be resolved.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BrokenLink {
    pub source_id: NoteId,
    pub raw_target: String,
    pub span: Span,
}

/// A link matching multiple candidate notes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AmbiguousLink {
    pub source_id: NoteId,
    pub raw_target: String,
    pub candidates: Vec<NoteId>,
    pub span: Span,
}

/// An embedded local asset whose file is missing from the vault.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MissingAsset {
    pub source_id: NoteId,
    pub target: String,
    pub span: Span,
}

/// A parse diagnostic attached to its source note.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NoteDiagnostic {
    pub note_id: NoteId,
    pub diagnostic: Diagnostic,
}

/// Aggregate counts of all audit findings.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AuditSummary {
    pub total_notes: usize,
    pub broken_link_count: usize,
    pub ambiguous_link_count: usize,
    pub orphan_count: usize,
    pub isolated_count: usize,
    pub missing_asset_count: usize,
    pub diagnostic_count: usize,
}

/// Full deterministic audit report for a vault.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AuditReport {
    pub summary: AuditSummary,
    pub broken_links: Vec<BrokenLink>,
    pub ambiguous_links: Vec<AmbiguousLink>,
    pub orphan_notes: Vec<NoteId>,
    pub isolated_notes: Vec<NoteId>,
    pub missing_assets: Vec<MissingAsset>,
    pub parse_diagnostics: Vec<NoteDiagnostic>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub file_diagnostics: Vec<FileDiagnostic>,
}

/// Audit the indexed vault state against the vault store.
pub fn audit_vault(index: &VaultIndex, store: &VaultStore) -> Result<AuditReport, MicaError> {
    let total_notes = index.notes().len();
    let broken_links = collect_broken_links(index);
    let ambiguous_links = collect_ambiguous_links(index);
    let orphan_notes = collect_orphan_notes(index);
    let isolated_notes = collect_isolated_notes(index);
    let missing_assets = collect_missing_assets(index, store);
    let parse_diagnostics = collect_parse_diagnostics(index);
    let file_diagnostics = index.diagnostics().to_vec();
    let summary = AuditSummary {
        total_notes,
        broken_link_count: broken_links.len(),
        ambiguous_link_count: ambiguous_links.len(),
        orphan_count: orphan_notes.len(),
        isolated_count: isolated_notes.len(),
        missing_asset_count: missing_assets.len(),
        diagnostic_count: parse_diagnostics.len(),
    };
    Ok(AuditReport {
        summary,
        broken_links,
        ambiguous_links,
        orphan_notes,
        isolated_notes,
        missing_assets,
        parse_diagnostics,
        file_diagnostics,
    })
}

fn collect_broken_links(index: &VaultIndex) -> Vec<BrokenLink> {
    let mut links = Vec::new();
    for source_id in index.notes().keys() {
        for link in index.outgoing_links(source_id) {
            if link.resolution == LinkResolution::Broken {
                links.push(BrokenLink {
                    source_id: source_id.clone(),
                    raw_target: link.raw_target.clone(),
                    span: link.span,
                });
            }
        }
    }
    links
}

fn collect_ambiguous_links(index: &VaultIndex) -> Vec<AmbiguousLink> {
    let mut links = Vec::new();
    for source_id in index.notes().keys() {
        for link in index.outgoing_links(source_id) {
            if let LinkResolution::Ambiguous { candidates } = &link.resolution {
                links.push(AmbiguousLink {
                    source_id: source_id.clone(),
                    raw_target: link.raw_target.clone(),
                    candidates: candidates.clone(),
                    span: link.span,
                });
            }
        }
    }
    links
}

fn collect_orphan_notes(index: &VaultIndex) -> Vec<NoteId> {
    index
        .notes()
        .keys()
        .filter(|id| !has_incoming_from_other(index, id))
        .cloned()
        .collect()
}

fn collect_isolated_notes(index: &VaultIndex) -> Vec<NoteId> {
    index
        .notes()
        .keys()
        .filter(|id| !has_incoming_from_other(index, id) && !has_outgoing_to_other(index, id))
        .cloned()
        .collect()
}

fn has_incoming_from_other(index: &VaultIndex, id: &NoteId) -> bool {
    index
        .backlinks(id)
        .iter()
        .any(|backlink| &backlink.source_id != id)
}

fn has_outgoing_to_other(index: &VaultIndex, id: &NoteId) -> bool {
    index.outgoing_links(id).iter().any(|link| {
        matches!(
            &link.resolution,
            LinkResolution::Resolved { target, .. } if target != id
        )
    })
}

fn collect_missing_assets(index: &VaultIndex, store: &VaultStore) -> Vec<MissingAsset> {
    let mut missing = Vec::new();
    for (source_id, note) in index.notes() {
        for asset in &note.assets {
            if is_external_url(&asset.target) {
                continue;
            }
            if !store.asset_exists(source_id, &asset.target) {
                missing.push(MissingAsset {
                    source_id: source_id.clone(),
                    target: asset.target.clone(),
                    span: asset.span,
                });
            }
        }
    }
    missing
}

fn collect_parse_diagnostics(index: &VaultIndex) -> Vec<NoteDiagnostic> {
    let mut diagnostics = Vec::new();
    for (note_id, note) in index.notes() {
        for diagnostic in &note.diagnostics {
            diagnostics.push(NoteDiagnostic {
                note_id: note_id.clone(),
                diagnostic: diagnostic.clone(),
            });
        }
    }
    diagnostics
}

fn is_external_url(target: &str) -> bool {
    let lower = target.trim().to_ascii_lowercase();
    EXTERNAL_URL_PREFIXES
        .iter()
        .any(|prefix| lower.starts_with(prefix))
}
