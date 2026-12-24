//! `mica serve`: HTTP API and embedded web panel backed by the live vault index.

mod attachment_routes;
mod dto;
mod inbox_routes;
mod multipart;
mod routes;
mod tag_routes;
mod write_routes;

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::mpsc::Receiver;
use std::time::Duration;

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use clap::Args;
use mica_core::{
    LiveVault, MicaError, VaultConfig, VaultIndex, VaultStore, VaultWatchEvent, VaultWatcher,
};

use crate::commands::CommandError;

const WATCH_DEBOUNCE: Duration = Duration::from_millis(200);

/// Arguments for `mica serve`.
#[derive(Debug, Args)]
pub struct ServeArgs {
    /// Port to bind on 127.0.0.1.
    #[arg(long, short, default_value_t = 7717)]
    pub port: u16,
    /// Vault root directory.
    #[arg(long, short)]
    pub root: Option<PathBuf>,
    /// Vault root directory as a positional argument.
    pub dir: Option<PathBuf>,
    /// Seconds between periodic full reindexes (default 0 disables periodic rebuilds).
    #[arg(long, default_value_t = 0)]
    pub reindex_interval: u64,
}

/// Axum application state.
pub(crate) struct AppState {
    pub(crate) vault: Arc<LiveVault>,
}

/// API error mapped to an HTTP status code and plain-text body.
pub(crate) struct ApiError {
    status: StatusCode,
    message: String,
}

impl ApiError {
    fn with_status(status: StatusCode, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
        }
    }

    pub(crate) fn not_found(message: impl Into<String>) -> Self {
        Self::with_status(StatusCode::NOT_FOUND, message)
    }

    pub(crate) fn bad_request(message: impl Into<String>) -> Self {
        Self::with_status(StatusCode::BAD_REQUEST, message)
    }

    pub(crate) fn internal(message: impl Into<String>) -> Self {
        Self::with_status(StatusCode::INTERNAL_SERVER_ERROR, message)
    }
}

impl From<MicaError> for ApiError {
    fn from(err: MicaError) -> Self {
        let status = match &err {
            MicaError::NoteNotFound(_)
            | MicaError::FolderNotFound(_)
            | MicaError::TrashEntryNotFound(_)
            | MicaError::AttachmentNotFound(_) => StatusCode::NOT_FOUND,
            MicaError::NoteAlreadyExists(_)
            | MicaError::FolderAlreadyExists(_)
            | MicaError::AmbiguousRename { .. }
            | MicaError::ConfigConflict(_)
            | MicaError::TrashRestoreConflict { .. }
            | MicaError::AttachmentInUse { .. } => StatusCode::CONFLICT,
            MicaError::InvalidNoteId(_)
            | MicaError::MalformedFrontmatter { .. }
            | MicaError::InvalidOperation(_)
            | MicaError::PathOutsideVault(_) => StatusCode::BAD_REQUEST,
            MicaError::Io { .. }
            | MicaError::Config { .. }
            | MicaError::Index(_)
            | MicaError::Watch(_) => StatusCode::INTERNAL_SERVER_ERROR,
        };
        Self::with_status(status, err.to_string())
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.status, self.message).into_response()
    }
}

/// Run a blocking read-only vault operation on the blocking thread pool.
pub(crate) async fn run_read<T, F>(state: &AppState, f: F) -> Result<T, ApiError>
where
    T: Send + 'static,
    F: FnOnce(&VaultStore, &VaultIndex, &VaultConfig) -> Result<T, MicaError> + Send + 'static,
{
    let vault = Arc::clone(&state.vault);
    tokio::task::spawn_blocking(move || vault.with_read(f).map_err(ApiError::from))
        .await
        .map_err(|err| ApiError::internal(format!("vault task failed: {err}")))?
}

/// Run a blocking write operation serialized through the live vault.
pub(crate) async fn run_write<T, F>(state: &AppState, f: F) -> Result<T, ApiError>
where
    T: Send + 'static,
    F: FnOnce(&VaultStore, &mut VaultIndex, &VaultConfig) -> Result<T, MicaError> + Send + 'static,
{
    let vault = Arc::clone(&state.vault);
    tokio::task::spawn_blocking(move || vault.with_write(f).map_err(ApiError::from))
        .await
        .map_err(|err| ApiError::internal(format!("vault task failed: {err}")))?
}

/// Run the local web panel server until the process is interrupted or stopped.
pub async fn run(args: ServeArgs) -> Result<(), CommandError> {
    let root = args.root.or(args.dir).unwrap_or_else(|| PathBuf::from("."));
    let (vault, _) = LiveVault::open(&root).map_err(core_error)?;
    let vault = Arc::new(vault);
    let state = Arc::new(AppState {
        vault: Arc::clone(&vault),
    });

    let watcher_store = vault
        .with_read(|store, _, _| Ok(store.clone()))
        .map_err(core_error)?;
    let (watcher, events) =
        VaultWatcher::start(watcher_store, WATCH_DEBOUNCE).map_err(core_error)?;
    spawn_watch_thread(Arc::clone(&vault), watcher, events)?;
    spawn_reindex_task(Arc::clone(&vault), args.reindex_interval);

    let app = routes::router(Arc::clone(&state));
    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], args.port));
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .map_err(|err| CommandError::failure(format!("cannot bind {addr}: {err}")))?;
    let bound = listener
        .local_addr()
        .map_err(|err| CommandError::failure(format!("cannot read local address: {err}")))?;
    println!("Mica serving {} at http://{bound}", vault.root().display());

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .map_err(|err| CommandError::failure(format!("server error: {err}")))
}

fn spawn_watch_thread(
    vault: Arc<LiveVault>,
    watcher: VaultWatcher,
    events: Receiver<VaultWatchEvent>,
) -> Result<(), CommandError> {
    std::thread::Builder::new()
        .name("mica-watcher".to_owned())
        .spawn(move || watcher_loop(&vault, watcher, events))
        .map_err(|err| CommandError::failure(format!("cannot start watcher thread: {err}")))?;
    Ok(())
}

fn spawn_reindex_task(vault: Arc<LiveVault>, interval_secs: u64) {
    if interval_secs == 0 {
        return;
    }
    let period = Duration::from_secs(interval_secs);
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(period);
        ticker.tick().await;
        loop {
            ticker.tick().await;
            let task_vault = Arc::clone(&vault);
            match tokio::task::spawn_blocking(move || task_vault.rebuild_atomic()).await {
                Ok(Ok(_)) => {}
                Ok(Err(err)) => eprintln!("mica: periodic reindex failed: {err}"),
                Err(err) => eprintln!("mica: periodic reindex task failed: {err}"),
            }
        }
    });
}

fn watcher_loop(
    vault: &Arc<LiveVault>,
    mut _watcher: VaultWatcher,
    mut events: Receiver<VaultWatchEvent>,
) {
    while let Ok(event) = events.recv() {
        let is_config = matches!(event, VaultWatchEvent::ConfigChanged);
        if let Err(err) = vault.apply_watch_event(event) {
            eprintln!("mica: watcher event failed: {err}");
            continue;
        }
        if !is_config {
            continue;
        }
        let Ok(store) = vault.with_read(|store, _, _| Ok(store.clone())) else {
            eprintln!("mica: watcher cannot read reloaded store");
            continue;
        };
        match VaultWatcher::start(store, WATCH_DEBOUNCE) {
            Ok((restarted, restarted_events)) => {
                _watcher = restarted;
                events = restarted_events;
            }
            Err(err) => eprintln!("mica: watcher restart failed: {err}"),
        }
    }
}

async fn shutdown_signal() {
    let _ = tokio::signal::ctrl_c().await;
}

fn core_error(err: MicaError) -> CommandError {
    CommandError::failure(err.to_string())
}

#[cfg(test)]
mod tests {
    use clap::Parser;

    use super::ServeArgs;

    #[derive(Debug, Parser)]
    struct TestCli {
        #[command(flatten)]
        serve: ServeArgs,
    }

    #[test]
    fn reindex_interval_defaults_to_zero() {
        let cli = TestCli::parse_from(["mica", "--root", "."]);
        assert_eq!(cli.serve.reindex_interval, 0);
    }

    #[test]
    fn reindex_interval_accepts_explicit_value() {
        let cli = TestCli::parse_from(["mica", "--reindex-interval", "120"]);
        assert_eq!(cli.serve.reindex_interval, 120);
    }
}
