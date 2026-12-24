//! `mica reindex`: rebuild a local vault index or trigger a remote server rebuild.

use std::path::PathBuf;

use clap::Args;
use mica_core::SyncReport;

use crate::commands::remote::RemoteClient;
use crate::commands::{
    CommandError, dir_or_current, fail_core, open_vault, print_json, print_sync_report, to_json,
};

/// Arguments for `mica reindex`.
#[derive(Debug, Args)]
pub struct ReindexArgs {
    /// Vault directory for local rebuilds (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Base URL of a running `mica serve` instance.
    #[arg(long)]
    pub server: Option<String>,
    /// Print the `SyncReport` as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Rebuild the index of a local vault directly through the core library.
pub fn run_local(args: ReindexArgs) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir);
    let (store, mut index) = open_vault(&dir)?;
    let report = fail_core(index.rebuild(&store))?;
    if args.json {
        print_json(&to_json(&report)?);
    } else {
        print_sync_report(&report);
    }
    Ok(())
}

/// Run `POST /api/reindex` against an existing client and print the report.
pub fn run_with_client(client: &RemoteClient, json: bool) -> Result<(), CommandError> {
    let report: SyncReport = client.request_json::<(), SyncReport>("POST", "/api/reindex", None)?;
    if json {
        print_json(&to_json(&report)?);
    } else {
        print_sync_report(&report);
    }
    Ok(())
}
