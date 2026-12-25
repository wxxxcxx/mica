//! `mica audit`: sync the index and report vault health findings.

use std::path::PathBuf;

use clap::{Args, Subcommand};
use mica_core::{AuditReport, audit_vault, repair_issue_with_hash};

use crate::commands::{
    CommandError, dir_or_current, fail_core, open_vault, open_vault_with_config_for_write,
    print_json, to_json,
};

/// Arguments for `mica audit`.
#[derive(Debug, Args)]
pub struct AuditArgs {
    #[command(subcommand)]
    pub command: Option<AuditCommand>,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit the audit report as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Audit maintenance subcommands.
#[derive(Debug, Subcommand)]
pub enum AuditCommand {
    /// Repair one audit issue by its stable issue id.
    Repair(AuditRepairArgs),
}

/// Arguments for `mica audit repair`.
#[derive(Debug, Args)]
pub struct AuditRepairArgs {
    /// Stable issue id from the audit report.
    pub issue_id: String,
    /// Repair action (remove-link/create-note, full-path, remove-reference, dismiss).
    #[arg(long)]
    pub action: String,
    /// Optional expected content hash for optimistic concurrency control.
    #[arg(long)]
    pub expected_hash: Option<String>,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit the repair report as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Entry point for `mica audit`.
pub fn run(args: AuditArgs) -> Result<(), CommandError> {
    if let Some(AuditCommand::Repair(repair)) = args.command {
        return run_repair(repair);
    }
    let dir = dir_or_current(args.dir);
    let (store, mut index) = open_vault(&dir)?;
    fail_core(index.sync(&store))?;
    let report = fail_core(audit_vault(&index, &store))?;
    if args.json {
        let rendered = to_json(&report)?;
        print_json(&rendered);
    } else {
        print_human(&report);
    }
    Ok(())
}

fn run_repair(args: AuditRepairArgs) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir);
    let (config, store, mut index) = open_vault_with_config_for_write(&dir)?;
    let report = fail_core(repair_issue_with_hash(
        &store,
        &mut index,
        &config,
        &args.issue_id,
        &args.action,
        args.expected_hash.as_deref(),
    ))?;
    if args.json {
        print_json(&to_json(&report)?);
    } else {
        println!("repaired {} ({})", report.issue_id, report.action);
    }
    Ok(())
}

fn print_human(report: &AuditReport) {
    let summary = &report.summary;
    println!("Notes: {}", summary.total_notes);
    println!("Broken links: {}", summary.broken_link_count);
    println!("Ambiguous links: {}", summary.ambiguous_link_count);
    println!("Orphan notes: {}", summary.orphan_count);
    println!("Isolated notes: {}", summary.isolated_count);
    println!("Missing assets: {}", summary.missing_asset_count);
    println!("Parse diagnostics: {}", summary.diagnostic_count);

    if !report.broken_links.is_empty() {
        println!("\nBroken links:");
        for link in &report.broken_links {
            println!(
                "  [{}] {} -> {} (bytes {}..{})",
                link.id,
                link.source_id.as_str(),
                link.raw_target,
                link.span.start,
                link.span.end
            );
        }
    }
    if !report.ambiguous_links.is_empty() {
        println!("\nAmbiguous links:");
        for link in &report.ambiguous_links {
            let candidates: Vec<&str> = link.candidates.iter().map(|id| id.as_str()).collect();
            println!(
                "  [{}] {} -> {} (candidates: {})",
                link.id,
                link.source_id.as_str(),
                link.raw_target,
                candidates.join(", ")
            );
        }
    }
    if !report.orphan_notes.is_empty() {
        println!("\nOrphan notes:");
        for id in &report.orphan_notes {
            println!("  {}", id.as_str());
        }
    }
    if !report.isolated_notes.is_empty() {
        println!("\nIsolated notes:");
        for id in &report.isolated_notes {
            println!("  {}", id.as_str());
        }
    }
    if !report.missing_assets.is_empty() {
        println!("\nMissing assets:");
        for asset in &report.missing_assets {
            println!("  {} -> {}", asset.source_id.as_str(), asset.target);
        }
    }
    if !report.parse_diagnostics.is_empty() {
        println!("\nParse diagnostics:");
        for entry in &report.parse_diagnostics {
            println!(
                "  {} [{:?}]: {}",
                entry.note_id.as_str(),
                entry.diagnostic.kind,
                entry.diagnostic.message
            );
        }
    }
    if !report.file_diagnostics.is_empty() {
        println!("\nFile diagnostics:");
        for entry in &report.file_diagnostics {
            println!("  {}: {}", entry.path, entry.message);
        }
    }
}
