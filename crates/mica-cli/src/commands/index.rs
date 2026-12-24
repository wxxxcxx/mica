//! `mica index`: build or incrementally sync the in-memory index.

use std::path::PathBuf;

use clap::Args;

use crate::commands::{CommandError, dir_or_current, fail_core, open_vault, print_sync_report};

/// Arguments for `mica index`.
#[derive(Debug, Args)]
pub struct IndexArgs {
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Drop the existing index and rebuild it from scratch.
    #[arg(long)]
    pub rebuild: bool,
}

/// Entry point for `mica index`.
pub fn run(args: IndexArgs) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir);
    let (store, mut index) = open_vault(&dir)?;
    let report = if args.rebuild {
        fail_core(index.rebuild(&store))?
    } else {
        fail_core(index.sync(&store))?
    };
    print_sync_report(&report);
    for diagnostic in index.diagnostics() {
        eprintln!(
            "mica: diagnostic: {}: {}",
            diagnostic.path, diagnostic.message
        );
    }
    Ok(())
}
