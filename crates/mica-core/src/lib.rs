//! mica-core: parse Markdown notes into metadata (tags, dates, links).
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

pub mod attachments;
pub mod audit;
pub mod config;
pub mod edit;
pub mod error;
pub mod inbox;
pub mod index;
pub mod model;
pub mod parse;
pub mod query;
pub mod resolve;
pub mod store;
pub mod trash;

pub use attachments::{
    AttachmentDeleteReport, AttachmentInUseError, AttachmentInfo, AttachmentUploadReport,
    delete_attachment, list_attachments, list_orphan_attachments, read_asset_bytes,
    save_attachment,
};
pub use audit::{
    AmbiguousLink, AuditReport, AuditSummary, BrokenLink, MissingAsset, NoteDiagnostic, audit_vault,
};
pub use config::{
    AttachmentsConfig, AttachmentsConfigPatch, CONFIG_FILE_NAME, ConfigField, ConfigOverrides,
    ConfigSource, NamingConfig, NamingConfigPatch, ResolvedAttachmentsConfig, ResolvedNamingConfig,
    ResolvedSearchConfig, ResolvedVaultConfig, SearchConfig, SearchConfigPatch, TokenizerKind,
    VaultConfig, VaultConfigPatch, apply_config_patch, resolve_vault_config,
    resolve_vault_config_from_env,
};
pub use edit::{
    CreateNoteOptions, FolderReport, FrontmatterPatch, MovePlan, MoveReport, NoteMovePair,
    PlannedLinkEdit, RenamePlan, RenameReport, append_body, append_note_body, apply_span_edits,
    create_note, move_entry, move_folder, patch_frontmatter, plan_move_entry, plan_move_folder,
    plan_rename, rename_note, render_new_note, rewrite_link_span, slugify, toggle_note_task,
    toggle_task, update_frontmatter,
};
pub use error::{Diagnostic, DiagnosticKind, MicaError};
pub use inbox::{
    INBOX_DIR, InboxCaptureRequest, InboxDateGroup, InboxItem, InboxPromoteReport,
    InboxPromoteRequest, capture_inbox_note, capture_inbox_note_at, list_inbox_groups,
    promote_inbox_note,
};
pub use index::{IndexStatus, LiveVault, SyncReport, VaultIndex};
pub use model::{
    AssetKind, AssetRef, CodeBlock, Frontmatter, FrontmatterFormat, Heading, LinkKind,
    LinkOccurrence, NoteId, NoteTimestamps, ParsedNote, Span, TagOccurrence, TaskItem,
};
pub use parse::{FrontmatterExtraction, extract_frontmatter, parse_note};
pub use query::{
    Backlink, FrontmatterPredicate, FuzzyMatch, GraphEdge, GraphNode, GraphOptions, NoteDetail,
    NoteFilter, NoteSort, NoteSummary, OutgoingLink, SearchHit, TagCount, TaskFilter, TaskRecord,
    VaultGraph, backlinks, export_graph, fuzzy_find, get_note, get_note_detail, list_notes,
    list_tags, list_tasks, outgoing_links, search_notes,
};
pub use resolve::{LinkResolution, LinkResolver, NoteRef};
pub use store::{ScannedFile, VaultStore, VaultWatchEvent, VaultWatcher};
pub use trash::{
    TrashDeleteReport, TrashEmptyReport, TrashEntry, TrashItemKind, TrashRestoreReport,
    empty_trash, list_trash, purge_trash_entry, restore_trash_entry, trash_note, validate_trash_id,
};
