//! `mica tags`: list tags or run vault-wide rename, merge and delete operations.

use std::path::{Path, PathBuf};

use clap::{Args, Subcommand};
use mica_core::{
    MicaError, TagCount, TagMetadata, TagOpPlan, TagOpReport, VaultConfig, VaultIndex, VaultStore,
    delete_tag, list_tags, list_tags_with_metadata, merge_tags, plan_delete_tag, plan_merge_tags,
    plan_rename_tag, rename_tag,
};

use crate::commands::{
    CommandError, dir_or_current, fail_core, open_vault_with_config,
    open_vault_with_config_for_write, print_json, to_json, with_synced_vault,
};

/// Arguments for `mica tags`.
#[derive(Debug, Args)]
pub struct TagsArgs {
    /// Tag operation subcommand; omit to list tags with usage counts.
    #[command(subcommand)]
    pub command: Option<TagsCommand>,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit tag counts as JSON.
    #[arg(long)]
    pub json: bool,
    /// Include last-used timestamps and family totals.
    #[arg(long)]
    pub details: bool,
}

/// Subcommands for vault-wide tag maintenance.
#[derive(Debug, Subcommand)]
pub enum TagsCommand {
    /// Rename a tag across frontmatter and inline `#tag` occurrences.
    Rename {
        /// Existing tag name.
        from: String,
        /// New tag name.
        to: String,
        /// Vault directory (defaults to the current directory).
        dir: Option<PathBuf>,
        /// Show the planned edits without touching disk.
        #[arg(long)]
        dry_run: bool,
        /// Emit the plan or report as JSON.
        #[arg(long)]
        json: bool,
    },
    /// Merge one or more source tags into a target tag.
    Merge {
        /// Target tag name.
        target: String,
        /// Source tag to merge (repeatable, at least one).
        #[arg(long = "from", required = true, value_name = "SOURCE")]
        from: Vec<String>,
        /// Vault directory (defaults to the current directory).
        dir: Option<PathBuf>,
        /// Show the planned edits without touching disk.
        #[arg(long)]
        dry_run: bool,
        /// Emit the plan or report as JSON.
        #[arg(long)]
        json: bool,
    },
    /// Delete a tag from frontmatter and inline `#tag` occurrences.
    Delete {
        /// Tag name to delete.
        tag: String,
        /// Vault directory (defaults to the current directory).
        dir: Option<PathBuf>,
        /// Show the planned edits without touching disk.
        #[arg(long)]
        dry_run: bool,
        /// Emit the plan or report as JSON.
        #[arg(long)]
        json: bool,
    },
}

/// Entry point for `mica tags`.
pub fn run(args: TagsArgs) -> Result<(), CommandError> {
    match args.command {
        None => list(args.dir, args.json, args.details),
        Some(TagsCommand::Rename {
            from,
            to,
            dir,
            dry_run,
            json,
        }) => run_tag_op(
            &dir_or_current(dir),
            dry_run,
            json,
            |index, store| plan_rename_tag(index, store, &from, &to),
            |store, index, config| rename_tag(store, index, config, &from, &to),
        ),
        Some(TagsCommand::Merge {
            target,
            from,
            dir,
            dry_run,
            json,
        }) => run_tag_op(
            &dir_or_current(dir),
            dry_run,
            json,
            |index, store| plan_merge_tags(index, store, &from, &target),
            |store, index, config| merge_tags(store, index, config, &from, &target),
        ),
        Some(TagsCommand::Delete {
            tag,
            dir,
            dry_run,
            json,
        }) => run_tag_op(
            &dir_or_current(dir),
            dry_run,
            json,
            |index, store| plan_delete_tag(index, store, &tag),
            |store, index, config| delete_tag(store, index, config, &tag),
        ),
    }
}

fn list(dir: Option<PathBuf>, json: bool, details: bool) -> Result<(), CommandError> {
    let dir = dir_or_current(dir);
    if details {
        let tags = with_synced_vault(&dir, |_, index| fail_core(list_tags_with_metadata(index)))?;
        if json {
            print_json(&to_json(&tags)?);
        } else {
            print_human_details(&tags);
        }
        return Ok(());
    }
    let tags = with_synced_vault(&dir, |_, index| fail_core(list_tags(index)))?;
    if json {
        print_json(&to_json(&tags)?);
    } else {
        print_human(&tags);
    }
    Ok(())
}

fn print_human_details(tags: &[TagMetadata]) {
    for entry in tags {
        let last = entry.last_used.as_deref().unwrap_or("-");
        println!(
            "{} ({}, family={}, last_used={})",
            entry.tag, entry.count, entry.family_total, last
        );
    }
}

fn run_tag_op(
    dir: &Path,
    dry_run: bool,
    json: bool,
    plan: impl FnOnce(&VaultIndex, &VaultStore) -> Result<TagOpPlan, MicaError>,
    execute: impl FnOnce(&VaultStore, &mut VaultIndex, &VaultConfig) -> Result<TagOpReport, MicaError>,
) -> Result<(), CommandError> {
    let (config, store, mut index) = if dry_run {
        open_vault_with_config(dir)?
    } else {
        open_vault_with_config_for_write(dir)?
    };
    if dry_run {
        fail_core(index.sync(&store))?;
        let plan = fail_core(plan(&index, &store))?;
        if json {
            print_json(&to_json(&plan)?);
        } else {
            print_plan(&plan);
        }
        return Ok(());
    }
    let report = fail_core(execute(&store, &mut index, &config))?;
    if json {
        print_json(&to_json(&report)?);
    } else {
        print_report(&report);
    }
    Ok(())
}

fn print_human(tags: &[TagCount]) {
    for entry in tags {
        println!("{} ({})", entry.tag, entry.count);
    }
}

fn print_plan(plan: &TagOpPlan) {
    let target = plan.to.as_deref().unwrap_or("(deleted)");
    println!(
        "plan {}: {} -> {} ({} notes)",
        plan.op,
        plan.from.join(", "),
        target,
        plan.affected_notes.len()
    );
    for note in &plan.affected_notes {
        println!(
            "  {}: frontmatter={} inline={}",
            note.note_id.as_str(),
            note.frontmatter_changed,
            note.inline_edits
        );
    }
}

fn print_report(report: &TagOpReport) {
    if let Some(warning) = &report.index_warning {
        eprintln!("mica: warning: {warning}");
    }
    let target = report.to.as_deref().unwrap_or("(deleted)");
    println!(
        "{}: {} -> {} ({} notes, {} frontmatter, {} inline)",
        report.op,
        report.from.join(", "),
        target,
        report.updated_notes.len(),
        report.frontmatter_updates,
        report.inline_updates
    );
}
