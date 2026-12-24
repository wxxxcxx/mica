//! `mica index`: build or incrementally sync the SQLite index.

use std::path::PathBuf;

use mica_core::{SyncReport, VaultConfig, VaultIndex, VaultStore};

use crate::commands::{CommandError, fail_core};

#[derive(Debug)]
struct IndexArgs {
    dir: PathBuf,
    rebuild: bool,
}

/// Entry point for `mica index`.
pub fn run(args: &[String]) -> Result<(), CommandError> {
    let parsed = parse_args(args)?;
    let config = fail_core(VaultConfig::load(&parsed.dir))?;
    let store = fail_core(VaultStore::new(&parsed.dir, &config))?;
    let mut index = fail_core(VaultIndex::open(&parsed.dir, config.search.tokenizer))?;
    let report = if parsed.rebuild {
        fail_core(index.rebuild(&store))?
    } else {
        fail_core(index.sync(&store))?
    };
    print_report(&report);
    Ok(())
}

fn parse_args(args: &[String]) -> Result<IndexArgs, CommandError> {
    let mut parsed = IndexArgs {
        dir: PathBuf::from("."),
        rebuild: false,
    };
    let mut dir: Option<PathBuf> = None;
    for arg in args {
        match arg.as_str() {
            "--rebuild" => parsed.rebuild = true,
            other if other.starts_with('-') => {
                return Err(CommandError::usage(format!("unknown flag: {other}")));
            }
            other => {
                if dir.is_some() {
                    return Err(CommandError::usage(format!("unexpected argument: {other}")));
                }
                dir = Some(PathBuf::from(other));
            }
        }
    }
    if let Some(dir) = dir {
        parsed.dir = dir;
    }
    Ok(parsed)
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
