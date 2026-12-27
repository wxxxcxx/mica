//! Pure, zero-IO span-based editing helpers.

mod body;
mod create;
mod folder;
mod frontmatter;
mod mentions;
mod ops;
mod rename;
mod tags;

use crate::error::MicaError;

pub use body::{append_body, apply_span_edits, replace_body, rewrite_link_span, toggle_task};

/// Warning attached when files were written but the in-memory index update failed.
pub(crate) fn index_warning(err: &MicaError) -> String {
    format!("index update failed after files were written: {err}")
}
pub(crate) use create::note_id_from_options;
pub use create::{CreateNoteOptions, render_new_note, slugify};
pub use folder::{
    FolderReport, MovePlan, MoveReport, NoteMovePair, move_entry, move_folder, plan_move_entry,
    plan_move_folder,
};
pub use frontmatter::{FrontmatterPatch, PatchField, update_frontmatter};
pub(crate) use frontmatter::{json_string_array, render_fresh_block, trimmed_nonempty};
pub use mentions::link_mention;
pub use ops::{
    NoteEditResult, WriteOutcome, append_note_body, append_note_body_outcome, apply_note_edits,
    apply_note_content, apply_note_edits_with_body, create_note, create_note_with_cursor,
    create_note_with_cursor_outcome, create_note_with_cursor_outcome_at, duplicate_note,
    patch_frontmatter, patch_frontmatter_outcome, rename_note_title, set_favorite,
    toggle_note_task, toggle_note_task_outcome,
};
pub(crate) use rename::rename_note_with_patch;
pub use rename::{PlannedLinkEdit, RenamePlan, RenameReport, plan_rename, rename_note};
pub use tags::{
    TagEditSummary, TagOpPlan, TagOpReport, delete_tag, merge_tags, normalize_tag_name,
    plan_delete_tag, plan_merge_tags, plan_rename_tag, rename_tag,
};

#[cfg(test)]
#[path = "ops_tests.rs"]
mod ops_tests;
