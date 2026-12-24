//! `mica reindex`: trigger an atomic full rebuild on a running `mica serve`.

use clap::Args;
use mica_core::SyncReport;

use crate::commands::remote::{RemoteClient, env_api_token};
use crate::commands::{CommandError, print_json, print_sync_report, to_json};

/// Default URL of a local `mica serve` instance.
pub const DEFAULT_SERVER: &str = "http://127.0.0.1:7717";

/// Arguments for `mica reindex`.
#[derive(Debug, Args)]
pub struct ReindexArgs {
    /// Base URL of a running `mica serve` instance.
    #[arg(long)]
    pub server: Option<String>,
    /// Print the `SyncReport` as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Entry point for `mica reindex` using the `--server` flag and optional token env.
pub fn run(args: ReindexArgs) -> Result<(), CommandError> {
    let url = args.server.as_deref().unwrap_or(DEFAULT_SERVER);
    let client = RemoteClient::new(url, env_api_token())?;
    run_with_client(&client, args.json)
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
