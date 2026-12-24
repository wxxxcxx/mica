//! mica: command-line manager and local web panel for a Mica Markdown knowledge base.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::collections::{BTreeMap, BTreeSet};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::Arc;

use axum::extract::{Path as AxumPath, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use rust_embed::RustEmbed;
use serde::Serialize;

mod commands;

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

fn note_id_for_path(path: &str) -> Option<mica_core::NoteId> {
    mica_core::NoteId::new(path.to_string()).ok().or_else(|| {
        path.rsplit('/')
            .next()
            .and_then(|name| mica_core::NoteId::new(name.to_string()).ok())
    })
}

#[allow(clippy::print_stdout, clippy::print_stderr)] // CLI prints note metadata and errors to the terminal.
fn print_meta(path: &str, src: &str) {
    let Some(id) = note_id_for_path(path) else {
        eprintln!("mica: invalid note path: {path}");
        return;
    };
    let meta = mica_core::parse_note(id, src, None);
    let links: BTreeSet<String> = meta
        .links
        .iter()
        .map(|link| link.raw_target.clone())
        .collect();
    let mut dates = BTreeSet::new();
    if let Some(created) = &meta.timestamps.created {
        dates.insert(created.clone());
    }
    if let Some(updated) = &meta.timestamps.updated {
        dates.insert(updated.clone());
    }
    println!("title: {}", meta.title);
    println!("tags: {:?}", meta.all_tags());
    println!("dates: {:?}", dates);
    println!("links: {:?}", links);
}

#[allow(clippy::print_stdout, clippy::print_stderr)] // CLI prints command output and errors to the terminal.
#[tokio::main]
async fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("parse") => {
            let Some(path) = args.get(1) else {
                eprintln!("usage: mica parse <note.md>");
                return ExitCode::from(2);
            };
            match std::fs::read_to_string(path) {
                Ok(src) => {
                    print_meta(path, &src);
                    ExitCode::SUCCESS
                }
                Err(e) => {
                    eprintln!("mica: {path}: {e}");
                    ExitCode::FAILURE
                }
            }
        }
        Some("tags") => {
            let root = PathBuf::from(args.get(1).map(String::as_str).unwrap_or("."));
            let mut all = BTreeSet::new();
            for (_, meta, _) in collect_notes(&root) {
                all.extend(meta.all_tags());
            }
            for t in all {
                println!("{t}");
            }
            ExitCode::SUCCESS
        }
        Some("init") => commands::finish(commands::init::run(&args[1..])),
        Some("index") => commands::finish(commands::index::run(&args[1..])),
        Some("audit") => commands::finish(commands::audit::run(&args[1..])),
        Some("serve") => {
            let mut port: u16 = 7717;
            let mut root = PathBuf::from(".");
            let mut i = 1;
            while i < args.len() {
                match args[i].as_str() {
                    "--port" | "-p" => {
                        if let Some(v) = args.get(i + 1) {
                            port = v.parse().unwrap_or(port);
                            i += 1;
                        }
                    }
                    "--root" | "-r" => {
                        if let Some(v) = args.get(i + 1) {
                            root = PathBuf::from(v);
                            i += 1;
                        }
                    }
                    other => {
                        root = PathBuf::from(other);
                    }
                }
                i += 1;
            }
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
                    return ExitCode::FAILURE;
                }
            };
            println!("Mica serving {} at http://{addr}", root.display());
            if let Err(e) = axum::serve(listener, app).await {
                eprintln!("mica: server error: {e}");
                return ExitCode::FAILURE;
            }
            ExitCode::SUCCESS
        }
        _ => {
            eprintln!(
                "usage: mica <parse <note.md> | tags [dir] | serve [--port 7717] [--root dir] |\n\
                 init [dir] [--yes|-y] [--force|-f] [--tokenizer cjk_bigram|trigram|unicode61]\n\
                 [--frontmatter yaml|toml|json] [--ignore <pattern>] [--naming <template>] |\n\
                 index [dir] [--rebuild] | audit [dir] [--json]>"
            );
            ExitCode::from(2)
        }
    }
}
