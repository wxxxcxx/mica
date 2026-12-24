//! Legacy `mica serve` implementation, kept intact until the M3-T4 server refactor.

use std::collections::{BTreeMap, BTreeSet};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::extract::{Path as AxumPath, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use rust_embed::RustEmbed;
use serde::Serialize;

#[derive(RustEmbed)]
#[folder = "../mica-web/dist/"]
struct Assets;

#[derive(Clone)]
struct AppState {
    root: PathBuf,
}

#[derive(Serialize, Clone)]
struct NoteSummary {
    path: String,
    title: String,
    tags: Vec<String>,
    dates: Vec<String>,
    links: Vec<String>,
}

#[derive(Serialize)]
struct NoteDetail {
    #[serde(flatten)]
    summary: NoteSummary,
    content: String,
    backlinks: Vec<String>,
}

fn collect_notes(root: &Path) -> Vec<(String, mica_core::ParsedNote, String)> {
    let mut out = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
                if name.starts_with('.') || name == "node_modules" || name == "target" {
                    continue;
                }
                stack.push(p);
            } else if p.extension().is_some_and(|e| e == "md")
                && let Ok(src) = std::fs::read_to_string(&p)
            {
                let rel = p
                    .strip_prefix(root)
                    .unwrap_or(&p)
                    .to_string_lossy()
                    .trim_start_matches('/')
                    .to_string();
                let Ok(id) = mica_core::NoteId::new(rel.clone()) else {
                    continue;
                };
                let meta = mica_core::parse_note(id, &src, None);
                out.push((rel, meta, src));
            }
        }
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

fn summary(path: &str, meta: &mica_core::ParsedNote) -> NoteSummary {
    let mut dates = BTreeSet::new();
    if let Some(created) = &meta.timestamps.created {
        dates.insert(created.clone());
    }
    if let Some(updated) = &meta.timestamps.updated {
        dates.insert(updated.clone());
    }
    let links: BTreeSet<String> = meta
        .links
        .iter()
        .map(|link| link.raw_target.clone())
        .collect();
    NoteSummary {
        path: path.to_string(),
        title: meta.title.clone(),
        tags: meta.all_tags().into_iter().collect(),
        dates: dates.into_iter().collect(),
        links: links.into_iter().collect(),
    }
}

fn resolve_note(root: &Path, rel: &str) -> Option<PathBuf> {
    let candidate = root.join(rel);
    let canonical = candidate.canonicalize().ok()?;
    let root_canonical = root.canonicalize().ok()?;
    canonical.starts_with(root_canonical).then_some(canonical)
}

async fn api_notes(State(state): State<Arc<AppState>>) -> Json<Vec<NoteSummary>> {
    let notes = collect_notes(&state.root);
    Json(notes.iter().map(|(p, m, _)| summary(p, m)).collect())
}

async fn api_note(
    State(state): State<Arc<AppState>>,
    AxumPath(path): AxumPath<String>,
) -> Result<Json<NoteDetail>, (StatusCode, String)> {
    let Some(full) = resolve_note(&state.root, &path) else {
        return Err((StatusCode::NOT_FOUND, "note not found".into()));
    };
    let Ok(content) = std::fs::read_to_string(&full) else {
        return Err((StatusCode::NOT_FOUND, "note not readable".into()));
    };
    let Ok(id) = mica_core::NoteId::new(path.clone()) else {
        return Err((StatusCode::NOT_FOUND, "note not found".into()));
    };
    let meta = mica_core::parse_note(id, &content, None);
    let stem = Path::new(&path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string();
    let all = collect_notes(&state.root);
    let mut backlinks: Vec<String> = all
        .iter()
        .filter(|(p, m, _)| {
            p != &path
                && m.links.iter().any(|l| {
                    l.raw_target == stem || l.raw_target == path || l.raw_target == meta.title
                })
        })
        .map(|(p, _, _)| p.clone())
        .collect();
    backlinks.sort();
    Ok(Json(NoteDetail {
        summary: summary(&path, &meta),
        content,
        backlinks,
    }))
}

async fn api_tags(State(state): State<Arc<AppState>>) -> Json<BTreeMap<String, usize>> {
    let mut counts = BTreeMap::new();
    for (_, meta, _) in collect_notes(&state.root) {
        for t in meta.all_tags() {
            *counts.entry(t).or_insert(0) += 1;
        }
    }
    Json(counts)
}

#[derive(Serialize)]
struct Graph {
    nodes: Vec<GraphNode>,
    edges: Vec<GraphEdge>,
}

#[derive(Serialize)]
struct GraphNode {
    id: String,
    title: String,
    tags: Vec<String>,
}

#[derive(Serialize)]
struct GraphEdge {
    source: String,
    target: String,
}

async fn api_graph(State(state): State<Arc<AppState>>) -> Json<Graph> {
    let notes = collect_notes(&state.root);
    let mut by_name: BTreeMap<String, String> = BTreeMap::new();
    for (p, m, _) in &notes {
        let stem = Path::new(p)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_string();
        by_name.insert(stem.clone(), p.clone());
        by_name.insert(m.title.clone(), p.clone());
    }
    let mut edges = Vec::new();
    for (p, m, _) in &notes {
        for l in &m.links {
            if let Some(target) = by_name.get(&l.raw_target)
                && target != p
            {
                edges.push(GraphEdge {
                    source: p.clone(),
                    target: target.clone(),
                });
            }
        }
    }
    let nodes = notes
        .iter()
        .map(|(p, m, _)| GraphNode {
            id: p.clone(),
            title: m.title.clone(),
            tags: m.all_tags().into_iter().collect(),
        })
        .collect();
    Json(Graph { nodes, edges })
}

async fn serve_asset(path: &str) -> Response {
    let path = path.trim_start_matches('/');
    let path = if path.is_empty() { "index.html" } else { path };
    let asset = Assets::get(path).or_else(|| Assets::get("index.html"));
    match asset {
        Some(content) => {
            let mime = mime_guess::from_path(path).first_or_octet_stream();
            (
                [(header::CONTENT_TYPE, mime.as_ref().to_string())],
                content.data,
            )
                .into_response()
        }
        None => (StatusCode::NOT_FOUND, "not found").into_response(),
    }
}

async fn static_handler(uri: axum::http::Uri) -> Response {
    serve_asset(uri.path()).await
}

/// Run the local web panel server until the process is interrupted.
#[allow(clippy::print_stdout, clippy::print_stderr)] // CLI prints the bind address and server errors.
pub async fn run(port: u16, root: PathBuf) -> std::process::ExitCode {
    let state = Arc::new(AppState { root: root.clone() });
    let app = Router::new()
        .route("/api/notes", get(api_notes))
        .route("/api/note/{*path}", get(api_note))
        .route("/api/tags", get(api_tags))
        .route("/api/graph", get(api_graph))
        .fallback(static_handler)
        .with_state(state);
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let listener = match tokio::net::TcpListener::bind(addr).await {
        Ok(l) => l,
        Err(e) => {
            eprintln!("mica: cannot bind {addr}: {e}");
            return std::process::ExitCode::FAILURE;
        }
    };
    println!("Mica serving {} at http://{addr}", root.display());
    if let Err(e) = axum::serve(listener, app).await {
        eprintln!("mica: server error: {e}");
        return std::process::ExitCode::FAILURE;
    }
    std::process::ExitCode::SUCCESS
}
