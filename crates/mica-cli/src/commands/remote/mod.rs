//! Remote forwarding layer for running `mica` commands against a `mica serve` instance.

pub mod client;
mod dispatch;
mod output;

pub use client::RemoteClient;
pub use dispatch::dispatch;

/// Read an optional `MICA_API_TOKEN` value, ignoring empty or whitespace-only values.
pub fn env_api_token() -> Option<String> {
    std::env::var("MICA_API_TOKEN")
        .ok()
        .filter(|value| !value.trim().is_empty())
}
