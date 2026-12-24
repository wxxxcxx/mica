//! `mica index`: build or incrementally sync the SQLite index.

use std::path::PathBuf;

use clap::Args;
use mica_core::SyncReport;

use crate::commands::{CommandError, dir_or_current, fail_core, open_vault};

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
    print_report(&report);
    Ok(())
}

#[allow(clippy::print_stdout)] // CLI prints the index statistics line on stdout.
fn print_report(report: &SyncReport) {
    println!(
        "index: added={} updated={} unchanged={} removed={} rebuilt={} \
         links_recomputed={} duration_ms={}",
        report.added,
        report.updated,
        report.unchanged,
        report.removed,
        report.rebuilt,
        report.links_recomputed,
        report.duration_ms,
    );
}
