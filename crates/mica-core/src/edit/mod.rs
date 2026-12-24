//! Pure, zero-IO span-based editing helpers.

mod body;
mod create;
mod folder;
mod frontmatter;
mod ops;
mod rename;

pub use body::{append_body, apply_span_edits, rewrite_link_span, toggle_task};
pub use create::{CreateNoteOptions, render_new_note, slugify};
pub use folder::{
    FolderReport, MovePlan, MoveReport, NoteMovePair, move_entry, move_folder, plan_move_entry,
    plan_move_folder,
};
pub use frontmatter::{FrontmatterPatch, update_frontmatter};
pub use ops::{append_note_body, create_note, patch_frontmatter, toggle_note_task};
pub use rename::{PlannedLinkEdit, RenamePlan, RenameReport, plan_rename, rename_note};
