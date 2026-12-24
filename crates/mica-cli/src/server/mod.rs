//! `mica serve`: HTTP API and embedded web panel backed by the vault index.

mod dto;
mod routes;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use clap::Args;
use mica_core::{MicaError, VaultConfig, VaultIndex, VaultStore, VaultWatchEvent, VaultWatcher};

use crate::commands::CommandError;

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
}

/// Axum application state.
pub(crate) struct AppState {
    pub(crate) vault: Arc<Mutex<VaultRuntime>>,
}

/// Run the local web panel server until the process is interrupted or stopped.
pub async fn run(args: ServeArgs) -> Result<(), CommandError> {
    let root = args.root.or(args.dir).unwrap_or_else(|| PathBuf::from("."));
    let runtime = open_runtime(&root)?;
    let state = Arc::new(AppState {
        vault: Arc::new(Mutex::new(runtime)),
    });

    let config = VaultConfig::load(&root).map_err(core_error)?;
    let watcher_store = VaultStore::new(&root, &config).map_err(core_error)?;
    let (watcher, events) =
        VaultWatcher::start(watcher_store, Duration::from_millis(300)).map_err(core_error)?;
    spawn_watch_thread(Arc::clone(&state.vault), events)?;

    let app = routes::router(Arc::clone(&state));
    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], args.port));
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .map_err(|err| CommandError::failure(format!("cannot bind {addr}: {err}")))?;
    let bound = listener
        .local_addr()
        .map_err(|err| CommandError::failure(format!("cannot read local address: {err}")))?;
    println!("Mica serving {} at http://{bound}", root.display());

    let result = axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await;
    drop(watcher);
    result.map_err(|err| CommandError::failure(format!("server error: {err}")))
}

fn open_runtime(root: &Path) -> Result<VaultRuntime, CommandError> {
    let config = VaultConfig::load(root).map_err(core_error)?;
    let store = VaultStore::new(root, &config).map_err(core_error)?;
    let mut index = VaultIndex::open(store.root(), config.search.tokenizer).map_err(core_error)?;
    index.sync(&store).map_err(core_error)?;
    Ok(VaultRuntime {
        root: store.root().to_path_buf(),
        store,
        index,
    })
}

fn reload_runtime(root: &Path) -> Result<VaultRuntime, MicaError> {
    let config = VaultConfig::load(root)?;
    let store = VaultStore::new(root, &config)?;
    let mut index = VaultIndex::open(store.root(), config.search.tokenizer)?;
    index.sync(&store)?;
    Ok(VaultRuntime {
        root: store.root().to_path_buf(),
        store,
        index,
    })
}

fn spawn_watch_thread(
    vault: Arc<Mutex<VaultRuntime>>,
    events: std::sync::mpsc::Receiver<VaultWatchEvent>,
) -> Result<(), CommandError> {
    std::thread::Builder::new()
        .name("mica-watcher".to_owned())
        .spawn(move || {
            while let Ok(event) = events.recv() {
                apply_event(&vault, event);
            }
        })
        .map_err(|err| CommandError::failure(format!("cannot start watcher thread: {err}")))?;
    Ok(())
}

fn apply_event(vault: &Arc<Mutex<VaultRuntime>>, event: VaultWatchEvent) {
    match event {
        VaultWatchEvent::NoteChanged(_) | VaultWatchEvent::NoteRemoved(_) => {
            let Ok(mut runtime) = vault.lock() else {
                eprintln!("mica: watcher cannot lock vault runtime");
                return;
            };
            let VaultRuntime { store, index, .. } = &mut *runtime;
            if let Err(err) = index.sync(store) {
                eprintln!("mica: watcher sync failed: {err}");
            }
        }
        VaultWatchEvent::ConfigChanged => {
            let Ok(mut runtime) = vault.lock() else {
                eprintln!("mica: watcher cannot lock vault runtime");
                return;
            };
            let root = runtime.root.clone();
            match reload_runtime(&root) {
                Ok(reloaded) => *runtime = reloaded,
                Err(err) => eprintln!("mica: watcher config reload failed: {err}"),
            }
        }
    }
}

async fn shutdown_signal() {
    let _ = tokio::signal::ctrl_c().await;
}

fn core_error(err: MicaError) -> CommandError {
    CommandError::failure(err.to_string())
}
