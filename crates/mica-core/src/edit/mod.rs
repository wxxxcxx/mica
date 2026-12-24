//! Pure, zero-IO span-based editing helpers.

mod body;
mod create;
mod frontmatter;

pub use body::{append_body, apply_span_edits, rewrite_link_span, toggle_task};
pub use create::{CreateNoteOptions, render_new_note, slugify};
pub use frontmatter::{FrontmatterPatch, update_frontmatter};
