//! Pure, zero-IO span-based editing helpers.

mod body;
mod create;
mod folder;
mod frontmatter;
mod mentions;
mod ops;
mod rename;
mod tags;

pub use body::{append_body, apply_span_edits, rewrite_link_span, toggle_task};
pub(crate) use create::note_id_from_options;
pub use create::{CreateNoteOptions, render_new_note, slugify};
pub use folder::{
    FolderReport, MovePlan, MoveReport, NoteMovePair, move_entry, move_folder, plan_move_entry,
    plan_move_folder,
};
pub use frontmatter::{FrontmatterPatch, update_frontmatter};
pub(crate) use frontmatter::{json_string_array, render_fresh_block, trimmed_nonempty};
pub use mentions::link_mention;
pub use ops::{
    append_note_body, create_note, create_note_with_cursor, patch_frontmatter, toggle_note_task,
};
pub use rename::{PlannedLinkEdit, RenamePlan, RenameReport, plan_rename, rename_note};
pub use tags::{
    TagEditSummary, TagOpPlan, TagOpReport, delete_tag, merge_tags, normalize_tag_name,
    plan_delete_tag, plan_merge_tags, plan_rename_tag, rename_tag,
};
