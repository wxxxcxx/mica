//! `mica index`: build or incrementally sync the SQLite index.

use mica_core::SyncReport;

use crate::commands::{CommandError, fail_core, open_vault, parse_dir_and_flag};

/// Entry point for `mica index`.
pub fn run(args: &[String]) -> Result<(), CommandError> {
    let (dir, rebuild) = parse_dir_and_flag(args, "--rebuild")?;
    let (store, mut index) = open_vault(&dir)?;
    let report = if rebuild {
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
