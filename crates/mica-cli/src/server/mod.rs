//! `mica serve`: HTTP API and embedded web panel backed by the live vault index.

mod attachment_routes;
mod auth;
mod batch_d_routes;
mod dto;
mod guard;
mod history_routes;
mod inbox_routes;
mod mention_routes;
mod multipart;
mod query;
mod routes;
mod tag_routes;
mod task_routes;
mod template_routes;
mod write_routes;

use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use clap::Args;
use mica_core::{
    AutoCommitOutcome, LiveVault, MicaError, VaultConfig, VaultIndex, VaultStore, VaultWatchEvent,
    VaultWatcher, mark_auto_commit_pending, push_vault_remote, run_due_auto_commit_local,
    system_time_to_iso8601,
};

use crate::commands::CommandError;

const WATCH_DEBOUNCE: Duration = Duration::from_millis(200);

/// Arguments for `mica serve`.
#[derive(Args)]
pub struct ServeArgs {
    /// Port to bind on `--host`.
    #[arg(long, short, default_value_t = 7717)]
    pub port: u16,
    /// Address to bind; non-loopback addresses require an API token.
    #[arg(long, default_value = "127.0.0.1")]
    pub host: String,
    /// Vault root directory.
    #[arg(long, short)]
    pub root: Option<PathBuf>,
    /// Vault root directory as a positional argument.
    pub dir: Option<PathBuf>,
    /// Seconds between periodic full reindexes (default 0 disables periodic rebuilds).
    #[arg(long, default_value_t = 0)]
    pub reindex_interval: u64,
    /// Seconds of write quiescence before a silent auto-commit (0 disables).
    #[arg(long, default_value_t = 300)]
    pub auto_commit_debounce: u64,
    /// Login username for the single-user panel auth.
    #[arg(long)]
    pub auth_username: Option<String>,
    /// Display nickname shown after login.
    #[arg(long)]
    pub auth_nickname: Option<String>,
    /// Ignored for credentials; set MICA_PASSWORD in the environment instead.
    #[arg(long)]
    pub auth_password: Option<String>,
    /// Ignored for credentials; set MICA_API_TOKEN in the environment instead.
    #[arg(long)]
    pub api_token: Option<String>,
    /// Additional comma-separated hostnames allowed in Host/Origin checks.
    #[arg(long)]
    pub allowed_hosts: Option<String>,
}

impl std::fmt::Debug for ServeArgs {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ServeArgs")
            .field("port", &self.port)
            .field("host", &self.host)
            .field("root", &self.root)
            .field("dir", &self.dir)
            .field("reindex_interval", &self.reindex_interval)
            .field("auto_commit_debounce", &self.auto_commit_debounce)
            .field("auth_username", &self.auth_username)
            .field("auth_nickname", &self.auth_nickname)
            .field("auth_password", &self.auth_password.as_ref().map(|_| "***"))
            .field("api_token", &self.api_token.as_ref().map(|_| "***"))
            .field("allowed_hosts", &self.allowed_hosts)
            .finish()
    }
}

/// Mutable runtime bookkeeping for background auto-commits.
#[derive(Debug, Default)]
pub(crate) struct HistoryRuntime {
    pub(crate) last_auto_commit_at: Option<String>,
    pub(crate) last_push_error: Option<String>,
}

pub(crate) use dto::detail_dto;

/// Axum application state.
pub(crate) struct AppState {
    pub(crate) vault: Arc<LiveVault>,
    pub(crate) history_runtime: Arc<Mutex<HistoryRuntime>>,
    pub(crate) auth: Arc<auth::AuthState>,
    pub(crate) allowed_hosts: guard::AllowedHosts,
    pub(crate) trust_proxy: bool,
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
            | MicaError::AttachmentNotFound(_)
            | MicaError::TemplateNotFound(_) => StatusCode::NOT_FOUND,
            MicaError::NoteAlreadyExists(_)
            | MicaError::FolderAlreadyExists(_)
            | MicaError::AmbiguousRename { .. }
            | MicaError::ConfigConflict(_)
            | MicaError::TrashRestoreConflict { .. }
            | MicaError::AttachmentInUse { .. }
            | MicaError::ContentHashMismatch { .. } => StatusCode::CONFLICT,
            MicaError::InvalidNoteId(_)
            | MicaError::MalformedFrontmatter { .. }
            | MicaError::InvalidOperation(_)
            | MicaError::PathOutsideVault(_)
            | MicaError::InternalPathSymlink(_) => StatusCode::BAD_REQUEST,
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
    let root = args
        .root
        .clone()
        .or_else(|| args.dir.clone())
        .unwrap_or_else(|| PathBuf::from("."));
    let ip = args
        .host
        .parse::<IpAddr>()
        .map_err(|err| CommandError::usage(format!("invalid --host '{}': {err}", args.host)))?;
    let auth_config = auth::load_auth_config(&args);
    let trust_proxy = guard::trust_proxy_from_env();
    auth::warn_startup(&root, &args, &auth_config);
    match mica_core::tracked_sensitive_warnings(&root) {
        Ok(warnings) => {
            for warning in warnings {
                eprintln!("mica: warning: {warning}");
            }
        }
        Err(err) => eprintln!("mica: warning: cannot inspect tracked sensitive files: {err}"),
    }
    let explicit_allowed_hosts = guard::explicit_hosts_from_sources(args.allowed_hosts.as_deref());
    auth::validate_startup(ip, &auth_config, &explicit_allowed_hosts, trust_proxy)?;
    let allowed_hosts =
        guard::AllowedHosts::from_sources(&args.host, args.allowed_hosts.as_deref());
    let vault = Arc::new(LiveVault::open_deferred(&root).map_err(core_error)?);
    let history_runtime = Arc::new(Mutex::new(HistoryRuntime::default()));
    let watcher_store = vault
        .with_read(|store, _, _| Ok(store.clone()))
        .map_err(core_error)?;
    let (watcher, events) =
        VaultWatcher::start(watcher_store, WATCH_DEBOUNCE).map_err(core_error)?;
    let (dirty_tx, dirty_rx) = tokio::sync::mpsc::unbounded_channel::<()>();
    spawn_watch_thread(Arc::clone(&vault), watcher, events, dirty_tx)?;
    vault.rebuild_atomic().map_err(core_error)?;
    let state = Arc::new(AppState {
        vault: Arc::clone(&vault),
        history_runtime: Arc::clone(&history_runtime),
        auth: Arc::new(auth::AuthState::new(auth_config, &root)),
        allowed_hosts,
        trust_proxy,
    });
    spawn_reindex_task(Arc::clone(&vault), args.reindex_interval);
    spawn_auto_commit_task(
        Arc::clone(&vault),
        Arc::clone(&history_runtime),
        dirty_rx,
        args.auto_commit_debounce,
    );

    let app = routes::router(Arc::clone(&state));
    let addr = SocketAddr::new(ip, args.port);
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .map_err(|err| CommandError::failure(format!("cannot bind {addr}: {err}")))?;
    let bound = listener
        .local_addr()
        .map_err(|err| CommandError::failure(format!("cannot read local address: {err}")))?;
    println!("Mica serving {} at http://{bound}", vault.root().display());

    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown_signal())
    .await
    .map_err(|err| CommandError::failure(format!("server error: {err}")))
}

fn spawn_watch_thread(
    vault: Arc<LiveVault>,
    watcher: VaultWatcher,
    events: Receiver<VaultWatchEvent>,
    dirty: tokio::sync::mpsc::UnboundedSender<()>,
) -> Result<(), CommandError> {
    std::thread::Builder::new()
        .name("mica-watcher".to_owned())
        .spawn(move || watcher_loop(&vault, watcher, events, dirty))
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

fn spawn_auto_commit_task(
    vault: Arc<LiveVault>,
    runtime: Arc<Mutex<HistoryRuntime>>,
    mut dirty: tokio::sync::mpsc::UnboundedReceiver<()>,
    debounce_secs: u64,
) {
    if debounce_secs == 0 {
        return;
    }
    let debounce = Duration::from_secs(debounce_secs);
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(Duration::from_millis(500));
        loop {
            tokio::select! {
                signal = dirty.recv() => {
                    if signal.is_none() {
                        return;
                    }
                    let task_vault = Arc::clone(&vault);
                    let _ = tokio::task::spawn_blocking(move || {
                        task_vault.with_read(|store, _, config| {
                            if config.history.auto_commit {
                                mark_auto_commit_pending(store.root())?;
                            }
                            Ok(())
                        })
                    })
                    .await;
                }
                _ = ticker.tick() => {
                    let task_vault = Arc::clone(&vault);
                    let result = tokio::task::spawn_blocking(move || {
                        let outcome = task_vault.with_write(|store, _, config| {
                            run_due_auto_commit_local(
                                store.root(),
                                config,
                                debounce,
                                SystemTime::now(),
                            )
                        })?;
                        let push_target = if outcome.committed {
                            task_vault
                                .with_read(|_, _, config| {
                                    Ok(if config.history.auto_push {
                                        config.history.remote.clone()
                                    } else {
                                        None
                                    })
                                })
                                .ok()
                                .flatten()
                        } else {
                            None
                        };
                        Ok::<_, MicaError>((outcome, push_target))
                    })
                    .await;
                    match result {
                        Ok(Ok((outcome, push_target))) => {
                            record_auto_commit(&runtime, &outcome);
                            if let Some(remote) = push_target {
                                let root = vault.root().to_path_buf();
                                let runtime = Arc::clone(&runtime);
                                tokio::spawn(async move {
                                    let push = tokio::task::spawn_blocking(move || {
                                        push_vault_remote(&root, &remote)
                                    })
                                    .await;
                                    let error = match push {
                                        Ok(error) => error,
                                        Err(err) => Some(format!("push task failed: {err}")),
                                    };
                                    if let Ok(mut guard) = runtime.lock() {
                                        guard.last_push_error = error;
                                    }
                                });
                            }
                        }
                        Ok(Err(err)) => eprintln!("mica: auto-commit failed: {err}"),
                        Err(err) => eprintln!("mica: auto-commit task failed: {err}"),
                    }
                }
            }
        }
    });
}

fn record_auto_commit(runtime: &Mutex<HistoryRuntime>, outcome: &AutoCommitOutcome) {
    let Ok(mut guard) = runtime.lock() else {
        return;
    };
    if outcome.committed {
        guard.last_auto_commit_at = Some(system_time_to_iso8601(SystemTime::now()));
        if outcome.push_error.is_none() {
            guard.last_push_error = None;
        }
    }
    if let Some(err) = &outcome.push_error {
        guard.last_push_error = Some(err.clone());
    }
}

fn watcher_loop(
    vault: &Arc<LiveVault>,
    mut _watcher: VaultWatcher,
    mut events: Receiver<VaultWatchEvent>,
    dirty: tokio::sync::mpsc::UnboundedSender<()>,
) {
    while let Ok(event) = events.recv() {
        let is_config = matches!(event, VaultWatchEvent::ConfigChanged);
        let is_rescan = matches!(event, VaultWatchEvent::RescanRequired);
        match vault.apply_watch_event(event) {
            Ok(changed) => {
                // Reads triggered by the watcher itself re-emit open events, so only
                // mark the vault dirty when the index actually changed (or a rescan
                // was requested); otherwise the debounce timer would reset forever.
                if changed || is_rescan {
                    let _ = dirty.send(());
                }
            }
            Err(err) => {
                eprintln!("mica: watcher event failed: {err}");
                continue;
            }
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
    CommandError::from_core(err)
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
        assert_eq!(cli.serve.auto_commit_debounce, 300);
    }

    #[test]
    fn reindex_interval_accepts_explicit_value() {
        let cli = TestCli::parse_from(["mica", "--reindex-interval", "120"]);
        assert_eq!(cli.serve.reindex_interval, 120);
    }

    #[test]
    fn serve_args_debug_redacts_credentials() {
        let cli = TestCli::parse_from([
            "mica",
            "--auth-password",
            "serve-secret-password",
            "--api-token",
            "serve-secret-token",
        ]);
        let debug = format!("{:?}", cli.serve);
        assert!(!debug.contains("serve-secret-password"), "{debug}");
        assert!(!debug.contains("serve-secret-token"), "{debug}");
        assert!(debug.contains("***"), "{debug}");
    }
}
