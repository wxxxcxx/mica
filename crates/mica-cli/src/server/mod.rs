//! `mica serve`: HTTP API and embedded web panel backed by the vault index.

mod dto;
mod routes;
mod write_routes;

use std::path::{Path, PathBuf};
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use clap::Args;
use mica_core::{MicaError, VaultConfig, VaultIndex, VaultStore, VaultWatchEvent, VaultWatcher};

use crate::commands::CommandError;

const WATCH_DEBOUNCE: Duration = Duration::from_millis(300);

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
}

/// Shared vault handles protected by a single lock to keep `store` and `index`
/// consistent with each other.
pub(crate) struct VaultRuntime {
    pub(crate) root: PathBuf,
    pub(crate) store: VaultStore,
    pub(crate) index: VaultIndex,
    pub(crate) config: VaultConfig,
}

/// Axum application state.
pub(crate) struct AppState {
    pub(crate) vault: Arc<Mutex<VaultRuntime>>,
}

/// Run the local web panel server until the process is interrupted or stopped.
pub async fn run(args: ServeArgs) -> Result<(), CommandError> {
    let root = args.root.or(args.dir).unwrap_or_else(|| PathBuf::from("."));
    let runtime = build_runtime(&root).map_err(core_error)?;
    let state = Arc::new(AppState {
        vault: Arc::new(Mutex::new(runtime)),
    });

    let config = VaultConfig::load(&root).map_err(core_error)?;
    let watcher_store = VaultStore::new(&root, &config).map_err(core_error)?;
    let (watcher, events) =
        VaultWatcher::start(watcher_store, WATCH_DEBOUNCE).map_err(core_error)?;
    spawn_watch_thread(Arc::clone(&state.vault), watcher, events)?;

    let app = routes::router(Arc::clone(&state));
    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], args.port));
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .map_err(|err| CommandError::failure(format!("cannot bind {addr}: {err}")))?;
    let bound = listener
        .local_addr()
        .map_err(|err| CommandError::failure(format!("cannot read local address: {err}")))?;
    println!("Mica serving {} at http://{bound}", root.display());

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .map_err(|err| CommandError::failure(format!("server error: {err}")))
}

fn build_runtime(root: &Path) -> Result<VaultRuntime, MicaError> {
    let config = VaultConfig::load(root)?;
    let store = VaultStore::new(root, &config)?;
    let mut index = VaultIndex::open(store.root(), config.search.tokenizer)?;
    index.sync(&store)?;
    Ok(VaultRuntime {
        root: store.root().to_path_buf(),
        store,
        index,
        config,
    })
}

fn spawn_watch_thread(
    vault: Arc<Mutex<VaultRuntime>>,
    watcher: VaultWatcher,
    events: Receiver<VaultWatchEvent>,
) -> Result<(), CommandError> {
    std::thread::Builder::new()
        .name("mica-watcher".to_owned())
        .spawn(move || watcher_loop(&vault, watcher, events))
        .map_err(|err| CommandError::failure(format!("cannot start watcher thread: {err}")))?;
    Ok(())
}

fn watcher_loop(
    vault: &Arc<Mutex<VaultRuntime>>,
    mut _watcher: VaultWatcher,
    mut events: Receiver<VaultWatchEvent>,
) {
    while let Ok(event) = events.recv() {
        match event {
            VaultWatchEvent::NoteChanged(_) | VaultWatchEvent::NoteRemoved(_) => sync_index(vault),
            VaultWatchEvent::ConfigChanged => {
                let Some(store) = reload_runtime(vault) else {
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
    }
}

fn sync_index(vault: &Arc<Mutex<VaultRuntime>>) {
    let Ok(mut runtime) = vault.lock() else {
        eprintln!("mica: watcher cannot lock vault runtime");
        return;
    };
    let VaultRuntime { store, index, .. } = &mut *runtime;
    if let Err(err) = index.sync(store) {
        eprintln!("mica: watcher sync failed: {err}");
    }
}

fn reload_runtime(vault: &Arc<Mutex<VaultRuntime>>) -> Option<VaultStore> {
    let Ok(mut runtime) = vault.lock() else {
        eprintln!("mica: watcher cannot lock vault runtime");
        return None;
    };
    match build_runtime(&runtime.root) {
        Ok(reloaded) => {
            let store = reloaded.store.clone();
            *runtime = reloaded;
            Some(store)
        }
        Err(err) => {
            eprintln!("mica: watcher config reload failed: {err}");
            None
        }
    }
}

async fn shutdown_signal() {
    let _ = tokio::signal::ctrl_c().await;
}

fn core_error(err: MicaError) -> CommandError {
    CommandError::failure(err.to_string())
}
