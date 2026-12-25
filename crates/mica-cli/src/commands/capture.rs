//! `mica capture`: quickly capture a note into the inbox folder.

use std::path::PathBuf;

use clap::Args;
use mica_core::{InboxCaptureRequest, capture_inbox_note};

use crate::commands::{
    CommandError, dir_or_current, fail_core, open_vault_with_config_for_write, print_json, to_json,
};

/// Arguments for `mica capture`.
#[derive(Debug, Args)]
pub struct CaptureArgs {
    /// Text content of the captured note.
    pub text: String,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Explicit title overriding the first line of text.
    #[arg(long)]
    pub title: Option<String>,
    /// Tag to add to the note (repeatable).
    #[arg(long)]
    pub tag: Vec<String>,
    /// Emit the captured inbox item as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Entry point for `mica capture`.
pub fn run(args: CaptureArgs) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir);
    let (config, store, mut index) = open_vault_with_config_for_write(&dir)?;
    let request = InboxCaptureRequest {
        text: args.text,
        title: args.title,
        tags: args.tag,
    };
    let item = fail_core(capture_inbox_note(&store, &mut index, &config, &request))?;
    if args.json {
        let rendered = to_json(&item)?;
        print_json(&rendered);
    } else {
        println!("captured {}", item.path.as_str());
    }
    Ok(())
}
