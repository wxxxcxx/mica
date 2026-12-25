//! `mica activity`: list recent note activity from Git history or file timestamps.

use std::path::PathBuf;

use clap::Args;
use mica_core::activity_events;

use crate::commands::{
    CommandError, dir_or_current, display_timestamp, fail_core, load_config_and_store, print_json,
    to_json,
};

/// Arguments for `mica activity`.
#[derive(Debug, Args)]
pub struct ActivityArgs {
    /// Maximum number of events to return.
    #[arg(long, default_value_t = 50)]
    pub limit: usize,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit events as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Entry point for `mica activity`.
pub fn run(args: ActivityArgs) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir);
    let (config, store) = load_config_and_store(&dir)?;
    let (index, _) = fail_core(mica_core::VaultIndex::build(
        &store,
        config.search.tokenizer,
    ))?;
    let events = fail_core(activity_events(&store, &index, args.limit))?;
    if args.json {
        print_json(&to_json(&events)?);
    } else if events.is_empty() {
        println!("no activity");
    } else {
        for event in &events {
            println!(
                "{}\t{}\t{}\t{}",
                display_timestamp(&event.timestamp),
                event.kind,
                event.note_id.as_str(),
                event.title
            );
        }
    }
    Ok(())
}

pub(crate) fn print_events(events: &[mica_core::ActivityEvent]) {
    for event in events {
        println!(
            "{}\t{}\t{}\t{}",
            display_timestamp(&event.timestamp),
            event.kind,
            event.note_id.as_str(),
            event.title
        );
    }
}
