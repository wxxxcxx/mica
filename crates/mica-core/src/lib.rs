//! mica-core: parse Markdown notes into metadata (tags, dates, links).
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

pub mod activity;
pub mod attachments;
pub mod audit;
pub mod config;
pub mod edit;
pub mod error;
pub mod folders;
pub mod history;
pub mod inbox;
pub mod index;
pub mod internal;
pub mod model;
pub mod parse;
pub mod query;
pub mod resolve;
pub mod store;
pub mod templates;
pub mod timezone;
pub mod trash;

pub use activity::{ActivityEvent, activity_events};
pub use attachments::{
    AttachmentCleanupReport, AttachmentDeleteReport, AttachmentInUseError, AttachmentInfo,
    AttachmentUploadReport, AttachmentUploadResponse, cleanup_orphan_attachments,
    delete_attachment, list_attachments, list_orphan_attachments, read_asset_bytes,
    read_asset_bytes_near,
    save_attachment,
};
pub use audit::{
    AmbiguousLink, AuditReport, AuditSummary, BrokenLink, MissingAsset, NoteDiagnostic,
    OrphanIssue, RepairReport, audit_vault, issue_id, repair_issue, repair_issue_with_hash,
};
pub use config::{
    AttachmentsConfig, AttachmentsConfigPatch, CONFIG_FILE_NAME, ConfigField, ConfigOverrides,
    ConfigSource, DEFAULT_ATTACHMENTS_DIRECTORY, DEFAULT_INBOX_DIRECTORY, HistoryConfig,
    HistoryConfigPatch, InboxConfig, InboxConfigPatch, LEGACY_CONFIG_FILE_NAME,
    LayoutMigrationReport, NamingConfig, NamingConfigPatch, ResolvedAttachmentsConfig,
    ResolvedHistoryConfig, ResolvedInboxConfig, ResolvedNamingConfig, ResolvedSearchConfig,
    ResolvedTemplatesConfig, ResolvedVaultConfig, SearchConfig, SearchConfigPatch,
    TEMPLATES_DIRECTORY, TemplatesConfig, TemplatesConfigPatch, TokenizerKind, VaultConfig,
    VaultConfigPatch, apply_config_patch, config_file_path, migrate_legacy_vault_layout,
    resolve_vault_config, resolve_vault_config_from_env,
};
pub use edit::{
    CreateNoteOptions, FolderReport, FrontmatterPatch, MovePlan, MoveReport, NoteEditResult,
    NoteMovePair, PatchField, PlannedLinkEdit, RenamePlan, RenameReport, TagEditSummary, TagOpPlan,
    TagOpReport, WriteOutcome, append_body, append_note_body, append_note_body_outcome,
    apply_note_content, apply_note_edits, apply_note_edits_with_body, apply_span_edits, create_note,
    create_note_with_cursor, create_note_with_cursor_outcome, create_note_with_cursor_outcome_at,
    delete_tag, duplicate_note, link_mention, merge_tags, move_entry, move_folder,
    normalize_tag_name, patch_frontmatter, patch_frontmatter_outcome, plan_delete_tag,
    plan_merge_tags, plan_move_entry, plan_move_folder, plan_rename, plan_rename_tag, rename_note,
    rename_note_title, rename_tag, render_new_note, rewrite_link_span, set_favorite, slugify,
    toggle_note_task, toggle_note_task_outcome, toggle_task, update_frontmatter,
};
pub use error::{Diagnostic, DiagnosticKind, MicaError};
pub use folders::{
    FolderIconEntry, FolderInfo, list_folder_icons, list_folders_with_icons, set_folder_icon,
};
pub use history::{
    AUTO_COMMIT_DEBOUNCE_SECS, AUTO_COMMIT_PENDING_FILE, AutoCommitOutcome, HistoryCommit,
    HistoryRestoreReport, HistoryRevisionContent, HistoryStatus, auto_commit_vault,
    auto_commit_vault_at, clear_auto_commit_pending, history_status, init_history,
    mark_auto_commit_pending, mark_auto_commit_pending_at, note_history, notify_vault_write,
    pending_auto_commit_since, push_vault_remote, read_note_revision, restore_note_revision,
    run_due_auto_commit, run_due_auto_commit_local, sync_mica_gitignore,
    tracked_sensitive_warnings,
};
pub use inbox::{
    INBOX_ARCHIVE_DIRECTORY, INBOX_DIRECTORY, InboxCaptureRequest, InboxDateGroup, InboxItem,
    InboxPromoteReport, InboxPromoteRequest, archive_inbox_note, capture_inbox_note,
    capture_inbox_note_at, list_archived_inbox_groups, list_archived_inbox_groups_with_config,
    list_inbox_groups, list_inbox_groups_with_config, promote_inbox_note, unarchive_inbox_note,
};
pub use index::{FileDiagnostic, IndexStatus, LiveVault, SyncReport, VaultIndex};
pub use internal::{internal_dir_path, internal_file_path, internal_path};
pub use model::{
    AssetKind, AssetRef, CodeBlock, Frontmatter, FrontmatterFormat, Heading, LinkKind,
    LinkOccurrence, NoteId, NoteTimestamps, ParsedNote, Span, TagOccurrence, TaskItem,
    is_http_cover_url, validate_cover, validate_icon,
};
pub use parse::{FrontmatterExtraction, extract_frontmatter, parse_note};
pub use query::{
    Backlink, FrontmatterPredicate, FuzzyMatch, GraphEdge, GraphNode, GraphOptions, GraphScope,
    LinkMentionReport, NoteDetail, NoteFilter, NoteSort, NoteSummary, OutgoingLink, SearchHit,
    SearchOptions, TagCount, TagMetadata, TaskFilter, TaskRecord, TaskToggleReport,
    UnlinkedMention, VaultGraph, backlinks, export_graph, find_unlinked_mentions, fuzzy_find,
    fuzzy_find_with_options, get_note, get_note_detail, is_tag_query, list_notes, list_tags,
    list_tags_with_metadata, list_tasks, note_detail_from_disk, outgoing_links, search_by_tag,
    search_notes, search_notes_with_options, strip_tag_prefix,
};
pub use resolve::{LinkResolution, LinkResolver, NoteRef};
pub use store::{ScannedFile, VaultStore, VaultWatchEvent, VaultWatcher, system_time_to_iso8601};
pub use templates::{
    RenderedNote, TemplateContext, TemplateDateTime, TemplateDetail, TemplateInfo, TemplateLocale,
    VarValues, add_offset, copy_template, create_template, delete_template, expand_variables,
    format_date, get_template, iso_week, list_templates, list_templates_with_diagnostics,
    local_tz_offset_minutes, parse_date_baseline, parse_tz_offset, render_template,
    save_note_as_template, system_locale, update_template, validate_tz_offset_minutes,
    weekday_name,
};
pub use timezone::{
    format_system_time_in_timezone, format_utc_in_timezone, local_date_in_timezone, parse_utc_iso,
    parse_vault_locale, timezone_offset_minutes, timezone_offset_minutes_at, validate_timezone,
    vault_locale_str,
};
pub use trash::{
    TrashDeleteReport, TrashEmptyReport, TrashEntry, TrashItemKind, TrashRestoreReport,
    empty_trash, list_trash, list_trash_with_diagnostics, purge_trash_entry, restore_trash_entry,
    trash_folder, trash_note, validate_trash_id,
};

/// Hex-encoded BLAKE3 digest of `input`, used for stable content and session hashes.
pub fn hash_hex(input: &[u8]) -> String {
    blake3::hash(input).to_hex().to_string()
}
