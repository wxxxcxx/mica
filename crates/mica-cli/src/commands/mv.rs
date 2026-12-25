//! `mica mv`: move a note or folder and rewrite links.

use std::path::PathBuf;

use clap::Args;
use mica_core::{AmbiguousLink, MicaError, MovePlan, MoveReport, move_entry, plan_move_entry};

use crate::commands::{
    CommandError, dir_or_current, fail_core, open_vault, open_vault_for_write, print_json, to_json,
};

/// Arguments for `mica mv`.
#[derive(Debug, Args)]
pub struct MvArgs {
    /// Existing note id or folder path to move.
    pub from: String,
    /// Destination note id or folder path.
    pub to: String,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Show the planned link rewrites without touching disk.
    #[arg(long)]
    pub dry_run: bool,
    /// Emit the plan or report as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Entry point for `mica mv`.
pub fn run(args: MvArgs) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir);
    let (store, mut index) = if args.dry_run {
        open_vault(&dir)?
    } else {
        open_vault_for_write(&dir)?
    };
    if args.dry_run {
        fail_core(index.sync(&store))?;
        let plan = fail_core(plan_move_entry(&index, &store, &args.from, &args.to))?;
        if args.json {
            print_json(&to_json(&plan)?);
        } else {
            print_plan(&plan);
        }
        return Ok(());
    }
    match move_entry(&store, &mut index, &args.from, &args.to) {
        Ok(report) => {
            if args.json {
                print_json(&to_json(&report)?);
            } else {
                print_report(&report);
            }
            Ok(())
        }
        Err(err) => {
            if let MicaError::AmbiguousRename { blockers, .. } = &err {
                let mut message = err.to_string();
                for blocker in blockers {
                    message.push_str("\n  ");
                    message.push_str(&format_blocker(blocker));
                }
                return Err(CommandError::conflict(message));
            }
            fail_core(Err(err))
        }
    }
}

fn print_plan(plan: &MovePlan) {
    let kind = if plan.is_folder { "folder" } else { "note" };
    println!(
        "plan: {kind} {} -> {} ({} notes, {} link edits)",
        plan.from,
        plan.to,
        plan.moved_notes.len(),
        plan.link_edits.len()
    );
    for edit in &plan.link_edits {
        println!(
            "  {}: {} -> {} (bytes {}..{})",
            edit.source_id.as_str(),
            edit.old_target,
            edit.new_target,
            edit.span.start,
            edit.span.end
        );
    }
    if !plan.ambiguous_blockers.is_empty() {
        println!("ambiguous blockers: {}", plan.ambiguous_blockers.len());
        for blocker in &plan.ambiguous_blockers {
            println!("  {}", format_blocker(blocker));
        }
    }
}

fn print_report(report: &MoveReport) {
    let kind = if report.is_folder { "folder" } else { "note" };
    println!(
        "moved {kind} {} -> {} ({} notes, {} links rewritten across {} notes)",
        report.from,
        report.to,
        report.moved_notes.len(),
        report.rewritten_links,
        report.updated_notes.len()
    );
}

fn format_blocker(blocker: &AmbiguousLink) -> String {
    let candidates: Vec<&str> = blocker
        .candidates
        .iter()
        .map(|candidate| candidate.as_str())
        .collect();
    format!(
        "{} -> {} (candidates: {})",
        blocker.source_id.as_str(),
        blocker.raw_target,
        candidates.join(", ")
    )
}
