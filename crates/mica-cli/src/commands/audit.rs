//! `mica audit`: sync the index and report vault health findings.

use mica_core::{AuditReport, audit_vault};

use crate::commands::{CommandError, fail_core, open_vault, parse_dir_and_flag};

/// Entry point for `mica audit`.
pub fn run(args: &[String]) -> Result<(), CommandError> {
    let (dir, json) = parse_dir_and_flag(args, "--json")?;
    let (store, mut index) = open_vault(&dir)?;
    fail_core(index.sync(&store))?;
    let report = fail_core(audit_vault(&index, &store))?;
    if json {
        let rendered = serde_json::to_string_pretty(&report)
            .map_err(|err| CommandError::failure(format!("cannot serialize report: {err}")))?;
        print_json(&rendered);
    } else {
        print_human(&report);
    }
    Ok(())
}

#[allow(clippy::print_stdout)] // CLI prints the serialized JSON audit report on stdout.
fn print_json(rendered: &str) {
    println!("{rendered}");
}

#[allow(clippy::print_stdout)] // CLI prints the human-readable audit report on stdout.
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
                "  {} -> {} (bytes {}..{})",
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
                "  {} -> {} (candidates: {})",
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
}
