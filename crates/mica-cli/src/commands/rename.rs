//! `mica rename`: safely move or rename a note and rewrite links.

use std::path::PathBuf;

use clap::Args;
use mica_core::{
    AmbiguousLink, MicaError, RenamePlan, RenameReport, plan_rename, rename_note, rename_note_title,
};

use crate::commands::{
    CommandError, dir_or_current, fail_core, open_vault, open_vault_for_write,
    open_vault_with_config_for_write, parse_note_id, print_json, to_json,
};

/// Arguments for `mica rename`.
#[derive(Debug, Args)]
pub struct RenameArgs {
    /// Existing note id to rename or move.
    pub from: String,
    /// Destination note id for path rename.
    pub to: Option<String>,
    /// Rename only the frontmatter title, keeping the file path unchanged.
    #[arg(long)]
    pub title: Option<String>,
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
    let from = parse_note_id(&args.from)?;
    if let Some(title) = args.title {
        if args.dry_run {
            return Err(CommandError::failure(
                "--dry-run is not supported with --title",
            ));
        }
        let dir = dir_or_current(args.dir.or_else(|| args.to.map(PathBuf::from)));
        let (config, store, mut index) = open_vault_with_config_for_write(&dir)?;
        let summary = fail_core(rename_note_title(
            &store, &mut index, &config, &from, &title,
        ))?;
        if args.json {
            print_json(&to_json(&summary)?);
        } else {
            println!("renamed title {} -> {}", summary.id.as_str(), summary.title);
        }
        return Ok(());
    }
    let Some(to) = args.to else {
        return Err(CommandError::failure(
            "destination note id is required (or use --title to rename only the title)",
        ));
    };
    let to = parse_note_id(&to)?;
    let dir = dir_or_current(args.dir);
    let (store, mut index) = if args.dry_run {
        open_vault(&dir)?
    } else {
        open_vault_for_write(&dir)?
    };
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
        Err(err) => {
            if let MicaError::AmbiguousRename { blockers, .. } = &err {
                let mut message = err.to_string();
                for blocker in blockers {
                    message.push_str("\n  ");
                    message.push_str(&format_blocker(blocker));
                }
                return Err(CommandError::failure(message));
            }
            fail_core(Err(err))
        }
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
    if let Some(warning) = &report.index_warning {
        eprintln!("mica: warning: {warning}");
    }
    println!(
        "renamed {} -> {} ({} links rewritten across {} notes)",
        report.from.as_str(),
        report.to.as_str(),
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
