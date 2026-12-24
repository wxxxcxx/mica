//! HTTP routes backed by `mica_core::query` and the embedded web assets.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use axum::extract::{Path as AxumPath, Query, State};
use axum::http::{StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use mica_core::{
    GraphOptions, MicaError, NoteDetail, NoteFilter, NoteId, NoteSort, audit_vault, export_graph,
    fuzzy_find, get_note_detail, list_notes, list_tags, search_notes,
};
use rust_embed::RustEmbed;

use super::dto::{
    GraphQuery, NoteDetailDto, NoteSummaryDto, NotesQuery, SearchHitDto, SearchMode, SearchQuery,
};
use super::{AppState, VaultRuntime, write_routes};

#[derive(RustEmbed)]
#[folder = "../mica-web/dist/"]
struct Assets;

/// Build the axum router for the web panel and JSON API.
pub(crate) fn router(state: Arc<AppState>) -> Router {
    let notes = get(api_notes);
    let create_note = write_routes::api_create_note;
    let note = get(api_note);
    let patch_note = write_routes::api_patch_note;
    Router::new()
        .route("/api/notes", notes.post(create_note))
        .route("/api/note/{*path}", note.patch(patch_note))
        .route("/api/rename", post(write_routes::api_rename))
        .route("/api/search", get(api_search))
        .route("/api/tags", get(api_tags))
        .route("/api/graph", get(api_graph))
        .route("/api/audit", get(api_audit))
        .fallback(static_handler)
        .with_state(state)
}

pub(super) struct ApiError {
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

    pub(super) fn not_found(message: impl Into<String>) -> Self {
        Self::with_status(StatusCode::NOT_FOUND, message)
    }

    pub(super) fn bad_request(message: impl Into<String>) -> Self {
        Self::with_status(StatusCode::BAD_REQUEST, message)
    }

    pub(super) fn internal(message: impl Into<String>) -> Self {
        Self::with_status(StatusCode::INTERNAL_SERVER_ERROR, message)
    }
}

impl From<MicaError> for ApiError {
    fn from(err: MicaError) -> Self {
        let status = match &err {
            MicaError::NoteNotFound(_) => StatusCode::NOT_FOUND,
            MicaError::NoteAlreadyExists(_) | MicaError::AmbiguousRename { .. } => {
                StatusCode::CONFLICT
            }
            MicaError::InvalidNoteId(_)
            | MicaError::MalformedFrontmatter { .. }
            | MicaError::InvalidOperation(_)
            | MicaError::PathOutsideVault(_) => StatusCode::BAD_REQUEST,
            MicaError::Io { .. }
            | MicaError::Config { .. }
            | MicaError::Sqlite(_)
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

async fn run_query<T, F>(state: &AppState, f: F) -> Result<T, ApiError>
where
    T: Send + 'static,
    F: FnOnce(&VaultRuntime) -> Result<T, mica_core::MicaError> + Send + 'static,
{
    let vault = Arc::clone(&state.vault);
    tokio::task::spawn_blocking(move || {
        let runtime = vault
            .lock()
            .map_err(|_| ApiError::internal("vault lock poisoned"))?;
        f(&runtime).map_err(ApiError::from)
    })
    .await
    .map_err(|err| ApiError::internal(format!("query task failed: {err}")))?
}

fn normalize_tag(tag: Option<String>) -> Option<String> {
    tag.map(|value| value.trim().to_lowercase())
        .filter(|value| !value.is_empty())
}

async fn api_notes(
    State(state): State<Arc<AppState>>,
    Query(query): Query<NotesQuery>,
) -> Result<Json<Vec<NoteSummaryDto>>, ApiError> {
    let filter = note_filter(&query)?;
    let notes = run_query(&state, move |runtime| {
        let summaries = list_notes(&runtime.index, &filter)?;
        Ok(summaries
            .iter()
            .map(|summary| NoteSummaryDto::from_summary(&runtime.index, summary))
            .collect::<Vec<_>>())
    })
    .await?;
    Ok(Json(notes))
}

fn note_filter(query: &NotesQuery) -> Result<NoteFilter, ApiError> {
    let sort = match query.sort.as_deref() {
        None | Some("path") => NoteSort::PathAsc,
        Some("title") => NoteSort::TitleAsc,
        Some("updated") => NoteSort::UpdatedDesc,
        Some("created") => NoteSort::CreatedDesc,
        Some(other) => return Err(ApiError::bad_request(format!("unknown sort: {other}"))),
    };
    let path_prefix = query
        .path_prefix
        .as_deref()
        .map(str::trim)
        .filter(|prefix| !prefix.is_empty())
        .map(str::to_owned);
    Ok(NoteFilter {
        tags_all: normalize_tag(query.tag.clone()).into_iter().collect(),
        path_prefix,
        sort,
        limit: query.limit,
        offset: query.offset,
        ..NoteFilter::default()
    })
}

async fn api_note(
    State(state): State<Arc<AppState>>,
    AxumPath(raw_path): AxumPath<String>,
) -> Result<Json<NoteDetailDto>, ApiError> {
    let path = raw_path.trim_start_matches('/').to_owned();
    let id = NoteId::new(path).map_err(|_| ApiError::not_found("note not found"))?;
    let detail = run_query(&state, move |runtime| {
        get_note_detail(&runtime.index, &runtime.store, &id)
    })
    .await?
    .ok_or_else(|| ApiError::not_found("note not found"))?;
    Ok(Json(detail_dto(detail)))
}

pub(super) fn detail_dto(detail: NoteDetail) -> NoteDetailDto {
    let path = detail.summary.id.as_str();
    let backlinks = detail
        .backlinks
        .iter()
        .filter(|link| link.source_id.as_str() != path)
        .map(|link| link.source_id.as_str().to_owned())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    let links = detail
        .outgoing_links
        .iter()
        .map(|link| link.raw_target.clone())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    NoteDetailDto {
        summary: NoteSummaryDto::from_summary_and_links(&detail.summary, links),
        content: detail.content,
        backlinks,
        outgoing_links: detail.outgoing_links,
        headings: detail.headings,
        tasks: detail.tasks,
    }
}

async fn api_search(
    State(state): State<Arc<AppState>>,
    Query(query): Query<SearchQuery>,
) -> Result<Json<Vec<SearchHitDto>>, ApiError> {
    let text = query.q.unwrap_or_default();
    let limit = query.limit.unwrap_or(20);
    let tag = normalize_tag(query.tag);
    let hits = match query.mode.unwrap_or_default() {
        SearchMode::Fts => {
            let filter = NoteFilter {
                tags_all: tag.into_iter().collect(),
                ..NoteFilter::default()
            };
            run_query(&state, move |runtime| {
                let hits =
                    search_notes(&runtime.index, Some(&runtime.store), &text, &filter, limit)?;
                Ok(hits.into_iter().map(SearchHitDto::from_fts).collect())
            })
            .await?
        }
        SearchMode::Fuzzy => run_fuzzy(&state, text, tag, limit).await?,
    };
    Ok(Json(hits))
}

async fn run_fuzzy(
    state: &AppState,
    text: String,
    tag: Option<String>,
    limit: usize,
) -> Result<Vec<SearchHitDto>, ApiError> {
    run_query(state, move |runtime| {
        let fetch = if tag.is_some() { usize::MAX } else { limit };
        let matches = fuzzy_find(&runtime.index, &text, fetch)?;
        Ok(matches
            .into_iter()
            .filter(|hit| tag.as_ref().is_none_or(|tag| hit.note.tags.contains(tag)))
            .take(limit)
            .map(SearchHitDto::from_fuzzy)
            .collect())
    })
    .await
}

async fn api_tags(
    State(state): State<Arc<AppState>>,
) -> Result<Json<BTreeMap<String, usize>>, ApiError> {
    let tags = run_query(&state, |runtime| {
        let counts = list_tags(&runtime.index)?;
        Ok(counts
            .into_iter()
            .map(|entry| (entry.tag, entry.count))
            .collect::<BTreeMap<_, _>>())
    })
    .await?;
    Ok(Json(tags))
}

async fn api_graph(
    State(state): State<Arc<AppState>>,
    Query(query): Query<GraphQuery>,
) -> Result<Json<mica_core::VaultGraph>, ApiError> {
    let center = match query
        .center
        .as_deref()
        .map(str::trim)
        .filter(|raw| !raw.is_empty())
    {
        Some(raw) => Some(
            NoteId::new(raw)
                .map_err(|_| ApiError::bad_request(format!("invalid note id: {raw}")))?,
        ),
        None => None,
    };
    let options = GraphOptions {
        center,
        depth: query.depth,
        include_unresolved: query.include_unresolved.unwrap_or(false),
    };
    let graph = run_query(&state, move |runtime| {
        export_graph(&runtime.index, &options)
    })
    .await?;
    Ok(Json(graph))
}

async fn api_audit(
    State(state): State<Arc<AppState>>,
) -> Result<Json<mica_core::AuditReport>, ApiError> {
    let report = run_query(&state, |runtime| {
        audit_vault(&runtime.index, &runtime.store)
    })
    .await?;
    Ok(Json(report))
}

async fn serve_asset(path: &str) -> Response {
    let path = path.trim_start_matches('/');
    let path = if path.is_empty() { "index.html" } else { path };
    let resolved = if Assets::get(path).is_some() {
        path
    } else {
        "index.html"
    };
    match Assets::get(resolved) {
        Some(content) => {
            let mime = mime_guess::from_path(resolved).first_or_octet_stream();
            (
                [(header::CONTENT_TYPE, mime.as_ref().to_owned())],
                content.data,
            )
                .into_response()
        }
        None => (StatusCode::NOT_FOUND, "not found").into_response(),
    }
}

async fn static_handler(uri: Uri) -> Response {
    if uri.path().starts_with("/api/") {
        return ApiError::not_found("not found").into_response();
    }
    serve_asset(uri.path()).await
}
