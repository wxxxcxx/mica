//! `mica mentions`: list unlinked mentions and convert one into a wiki link.

use std::path::PathBuf;

use clap::{Args, Subcommand};
use mica_core::{NoteId, Span, UnlinkedMention, find_unlinked_mentions, link_mention};

use crate::commands::{
    CommandError, dir_or_current, fail_core, open_vault_for_write, print_json, to_json,
    with_synced_vault,
};

/// Arguments for `mica mentions`.
#[derive(Debug, Args)]
pub struct MentionsArgs {
    #[command(subcommand)]
    pub command: MentionsCommand,
}

/// Mention subcommands.
#[derive(Debug, Subcommand)]
pub enum MentionsCommand {
    /// List plain-text mentions of a target note.
    List(MentionsListArgs),
    /// Convert one mention span into a wiki link.
    Link(MentionsLinkArgs),
}

/// Arguments for `mica mentions list`.
#[derive(Debug, Args)]
pub struct MentionsListArgs {
    /// Target note id.
    pub note_id: String,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit mentions as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Arguments for `mica mentions link`.
#[derive(Debug, Args)]
pub struct MentionsLinkArgs {
    /// Target note id.
    pub note_id: String,
    /// Source note id containing the mention.
    #[arg(long)]
    pub source: String,
    /// Byte span as `start:end`.
    #[arg(long)]
    pub span: Option<String>,
    /// Span start byte offset.
    #[arg(long)]
    pub start: Option<usize>,
    /// Span end byte offset.
    #[arg(long)]
    pub end: Option<usize>,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit the link report as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Entry point for `mica mentions`.
pub fn run(args: MentionsArgs) -> Result<(), CommandError> {
    match args.command {
        MentionsCommand::List(args) => run_list(args),
        MentionsCommand::Link(args) => run_link(args),
    }
}

fn parse_note(raw: &str) -> Result<NoteId, CommandError> {
    fail_core(NoteId::new(raw.trim().to_owned()))
}

fn run_list(args: MentionsListArgs) -> Result<(), CommandError> {
    let target = parse_note(&args.note_id)?;
    let dir = dir_or_current(args.dir);
    let mentions = with_synced_vault(&dir, |store, index| {
        fail_core(find_unlinked_mentions(index, store, &target))
    })?;
    if args.json {
        print_json(&to_json(&mentions)?);
    } else {
        print_mentions(&mentions);
    }
    Ok(())
}

fn run_link(args: MentionsLinkArgs) -> Result<(), CommandError> {
    let target = parse_note(&args.note_id)?;
    let source = parse_note(&args.source)?;
    let span = parse_span(args.span.as_deref(), args.start, args.end)?;
    let dir = dir_or_current(args.dir);
    let (store, mut index) = open_vault_for_write(&dir)?;
    fail_core(index.sync(&store))?;
    let report = fail_core(link_mention(&store, &mut index, &target, &source, span))?;
    if args.json {
        print_json(&to_json(&report)?);
    } else {
        println!(
            "linked {} -> {}: {}",
            report.source_id.as_str(),
            report.target_id.as_str(),
            report.replacement
        );
    }
    Ok(())
}

pub(crate) fn parse_span(
    raw: Option<&str>,
    start: Option<usize>,
    end: Option<usize>,
) -> Result<Span, CommandError> {
    if let Some(raw) = raw {
        let (left, right) = raw.split_once(':').ok_or_else(|| {
            CommandError::failure(format!("invalid --span value: {raw} (expected start:end)"))
        })?;
        let start = left
            .parse::<usize>()
            .map_err(|_| CommandError::failure(format!("invalid span start: {left}")))?;
        let end = right
            .parse::<usize>()
            .map_err(|_| CommandError::failure(format!("invalid span end: {right}")))?;
        return Ok(Span { start, end });
    }
    match (start, end) {
        (Some(start), Some(end)) => Ok(Span { start, end }),
        _ => Err(CommandError::failure(
            "provide --span start:end or both --start and --end",
        )),
    }
}

pub(crate) fn print_mentions(mentions: &[UnlinkedMention]) {
    if mentions.is_empty() {
        println!("no unlinked mentions");
        return;
    }
    for mention in mentions {
        println!(
            "{}\t{}:{}\t{}",
            mention.source_id.as_str(),
            mention.span.start,
            mention.span.end,
            mention.matched_text
        );
    }
}
