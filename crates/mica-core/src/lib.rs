//! mica-core: parse Markdown notes into metadata (tags, dates, links).
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

pub mod attachments;
pub mod audit;
pub mod config;
pub mod edit;
pub mod error;
pub mod history;
pub mod inbox;
pub mod index;
pub mod model;
pub mod parse;
pub mod query;
pub mod resolve;
pub mod store;
pub mod templates;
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
    ConfigSource, HistoryConfig, HistoryConfigPatch, LocalAuthFile, NamingConfig,
    NamingConfigPatch, ResolvedAttachmentsConfig, ResolvedHistoryConfig, ResolvedNamingConfig,
    ResolvedSearchConfig, ResolvedTemplatesConfig, ResolvedVaultConfig, SearchConfig,
    SearchConfigPatch, TemplatesConfig, TemplatesConfigPatch, TokenizerKind, VaultConfig,
    VaultConfigPatch, apply_config_patch, load_local_auth_toml, resolve_vault_config,
    resolve_vault_config_from_env,
};
pub use edit::{
    CreateNoteOptions, FolderReport, FrontmatterPatch, MovePlan, MoveReport, NoteMovePair,
    PlannedLinkEdit, RenamePlan, RenameReport, TagEditSummary, TagOpPlan, TagOpReport, append_body,
    append_note_body, apply_span_edits, create_note, create_note_with_cursor, delete_tag,
    link_mention, merge_tags, move_entry, move_folder, normalize_tag_name, patch_frontmatter,
    plan_delete_tag, plan_merge_tags, plan_move_entry, plan_move_folder, plan_rename,
    plan_rename_tag, rename_note, rename_tag, render_new_note, rewrite_link_span, slugify,
    toggle_note_task, toggle_task, update_frontmatter,
};
pub use error::{Diagnostic, DiagnosticKind, MicaError};
pub use history::{
    AutoCommitOutcome, HistoryCommit, HistoryRestoreReport, HistoryRevisionContent, HistoryStatus,
    auto_commit_vault, history_status, init_history, note_history, read_note_revision,
    restore_note_revision, sync_mica_gitignore,
};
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
    Backlink, FrontmatterPredicate, FuzzyMatch, GraphEdge, GraphNode, GraphOptions,
    LinkMentionReport, NoteDetail, NoteFilter, NoteSort, NoteSummary, OutgoingLink, SearchHit,
    TagCount, TaskFilter, TaskRecord, UnlinkedMention, VaultGraph, backlinks, export_graph,
    find_unlinked_mentions, fuzzy_find, get_note, get_note_detail, is_tag_query, list_notes,
    list_tags, list_tasks, outgoing_links, search_by_tag, search_notes, strip_tag_prefix,
};
pub use resolve::{LinkResolution, LinkResolver, NoteRef};
pub use store::{ScannedFile, VaultStore, VaultWatchEvent, VaultWatcher, system_time_to_iso8601};
pub use templates::{
    RenderedNote, TemplateContext, TemplateDateTime, TemplateDetail, TemplateInfo, TemplateLocale,
    VarValues, add_offset, expand_variables, format_date, get_template, iso_week, list_templates,
    render_template, save_note_as_template, weekday_name,
};
pub use trash::{
    TrashDeleteReport, TrashEmptyReport, TrashEntry, TrashItemKind, TrashRestoreReport,
    empty_trash, list_trash, purge_trash_entry, restore_trash_entry, trash_note, validate_trash_id,
};

/// Hex-encoded BLAKE3 digest of `input`, used for stable content and session hashes.
pub fn hash_hex(input: &[u8]) -> String {
    blake3::hash(input).to_hex().to_string()
}
