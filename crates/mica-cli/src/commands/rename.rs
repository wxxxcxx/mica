//! `mica rename`: safely move or rename a note and rewrite links.

use std::path::PathBuf;

use clap::Args;
use mica_core::{
    AmbiguousLink, MicaError, NoteId, RenamePlan, RenameReport, plan_rename, rename_note,
};

use crate::commands::{CommandError, dir_or_current, fail_core, open_vault, print_json, to_json};

/// Arguments for `mica rename`.
#[derive(Debug, Args)]
pub struct RenameArgs {
    /// Existing note id to rename or move.
    pub from: String,
    /// Destination note id.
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

/// Entry point for `mica rename`.
pub fn run(args: RenameArgs) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir);
    let from = fail_core(NoteId::new(args.from.clone()))?;
    let to = fail_core(NoteId::new(args.to.clone()))?;
    let (store, mut index) = open_vault(&dir)?;
    if args.dry_run {
        fail_core(index.sync(&store))?;
        let plan = fail_core(plan_rename(&index, &store, &from, &to))?;
        if args.json {
            let rendered = to_json(&plan)?;
            print_json(&rendered);
        } else {
            print_plan(&plan);
        }
        return Ok(());
    }
    match rename_note(&store, &mut index, &from, &to) {
        Ok(report) => {
            if args.json {
                let rendered = to_json(&report)?;
                print_json(&rendered);
            } else {
                print_report(&report);
            }
            Ok(())
        }
        Err(MicaError::AmbiguousRename {
            from: blocked_from,
            blockers,
        }) => Err(CommandError::failure(format_ambiguous(
            &blocked_from,
            &blockers,
        ))),
        Err(err) => Err(CommandError::failure(err.to_string())),
    }
}

fn print_plan(plan: &RenamePlan) {
    println!(
        "plan: {} -> {} ({} link edits)",
        plan.from.as_str(),
        plan.to.as_str(),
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

fn print_report(report: &RenameReport) {
    println!(
        "renamed {} -> {} ({} links rewritten across {} notes)",
        report.from.as_str(),
        report.to.as_str(),
        report.rewritten_links,
        report.updated_notes.len()
    );
}

fn format_ambiguous(from: &NoteId, blockers: &[AmbiguousLink]) -> String {
    let mut message = format!(
        "ambiguous links block renaming {} ({} blockers)",
        from.as_str(),
        blockers.len()
    );
    for blocker in blockers {
        message.push_str("\n  ");
        message.push_str(&format_blocker(blocker));
    }
    message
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
