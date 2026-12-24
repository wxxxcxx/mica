//! `mica reindex`: trigger an atomic full rebuild on a running `mica serve`.

use std::io::{Read, Write};
use std::net::TcpStream;
use std::time::Duration;

use clap::Args;
use mica_core::SyncReport;

use crate::commands::{CommandError, print_json, print_sync_report, to_json};

const DEFAULT_SERVER: &str = "http://127.0.0.1:3000";
const HTTP_TIMEOUT: Duration = Duration::from_secs(60);

/// Arguments for `mica reindex`.
#[derive(Debug, Args)]
pub struct ReindexArgs {
    /// Base URL of a running `mica serve` instance.
    #[arg(long, default_value = DEFAULT_SERVER)]
    pub server: String,
    /// Print the `SyncReport` as JSON.
    #[arg(long)]
    pub json: bool,
}

struct Endpoint {
    address: String,
}

/// Entry point for `mica reindex`.
pub fn run(args: ReindexArgs) -> Result<(), CommandError> {
    let endpoint = parse_endpoint(&args.server)?;
    let body = post_reindex(&endpoint)?;
    let report: SyncReport = serde_json::from_str(&body)
        .map_err(|err| CommandError::failure(format!("cannot parse reindex report: {err}")))?;
    if args.json {
        print_json(&to_json(&report)?);
    } else {
        print_sync_report(&report);
    }
    Ok(())
}

fn parse_endpoint(raw: &str) -> Result<Endpoint, CommandError> {
    let trimmed = raw.trim().trim_end_matches('/');
    let rest = trimmed.strip_prefix("http://").ok_or_else(|| {
        CommandError::failure(format!(
            "unsupported server URL (expected http://host:port): {}",
            raw.trim()
        ))
    })?;
    if rest.is_empty() || rest.contains('/') {
        return Err(CommandError::failure(format!(
            "invalid server URL (expected http://host:port): {}",
            raw.trim()
        )));
    }
    let address = if rest.contains(':') {
        rest.to_owned()
    } else {
        format!("{rest}:80")
    };
    Ok(Endpoint { address })
}

fn post_reindex(endpoint: &Endpoint) -> Result<String, CommandError> {
    let mut stream = TcpStream::connect(&endpoint.address).map_err(|err| {
        CommandError::failure(format!("cannot connect to {}: {err}", endpoint.address))
    })?;
    stream
        .set_read_timeout(Some(HTTP_TIMEOUT))
        .map_err(|err| CommandError::failure(format!("cannot set read timeout: {err}")))?;
    stream
        .set_write_timeout(Some(HTTP_TIMEOUT))
        .map_err(|err| CommandError::failure(format!("cannot set write timeout: {err}")))?;
    let request = format!(
        "POST /api/reindex HTTP/1.1\r\nHost: {}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        endpoint.address
    );
    stream
        .write_all(request.as_bytes())
        .map_err(|err| CommandError::failure(format!("cannot send reindex request: {err}")))?;
    let mut raw = Vec::new();
    stream
        .read_to_end(&mut raw)
        .map_err(|err| CommandError::failure(format!("cannot read reindex response: {err}")))?;
    parse_response(&String::from_utf8_lossy(&raw))
}

fn parse_response(response: &str) -> Result<String, CommandError> {
    let (head, body) = response
        .split_once("\r\n\r\n")
        .ok_or_else(|| CommandError::failure("malformed HTTP response from server"))?;
    let status = head
        .split_whitespace()
        .nth(1)
        .and_then(|code| code.parse::<u16>().ok())
        .ok_or_else(|| CommandError::failure("missing HTTP status in server response"))?;
    let body = if head
        .to_ascii_lowercase()
        .contains("transfer-encoding: chunked")
    {
        decode_chunked(body)
    } else {
        body.to_owned()
    };
    if !(200..300).contains(&status) {
        return Err(CommandError::failure(format!(
            "server returned {status}: {}",
            body.trim()
        )));
    }
    Ok(body)
}

fn decode_chunked(raw: &str) -> String {
    let mut out = String::new();
    let mut rest = raw;
    while let Some((size_line, tail)) = rest.split_once("\r\n") {
        let Ok(size) = usize::from_str_radix(size_line.trim(), 16) else {
            break;
        };
        if size == 0 {
            break;
        }
        let Some(chunk) = tail.get(..size) else {
            out.push_str(tail);
            break;
        };
        out.push_str(chunk);
        rest = tail
            .get(size..)
            .and_then(|remaining| remaining.strip_prefix("\r\n"))
            .unwrap_or_default();
    }
    out
}
