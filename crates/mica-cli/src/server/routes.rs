//! HTTP routes backed by `mica_core::query` and the embedded web assets.

use std::collections::BTreeMap;
use std::sync::Arc;

use axum::extract::{DefaultBodyLimit, Path as AxumPath, Query, RawQuery, State};
use axum::http::{StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use mica_core::{
    GraphOptions, GraphScope, IndexStatus, NoteFilter, NoteId, NoteSort, ResolvedVaultConfig,
    SearchOptions, SyncReport, TagMetadata, TrashEntry, audit_vault, export_graph,
    fuzzy_find_with_options, get_note_detail, is_tag_query, list_notes, list_tags,
    list_tags_with_metadata, list_trash_with_diagnostics, search_by_tag, search_notes_with_options,
    strip_tag_prefix,
};
use rust_embed::RustEmbed;

use super::dto::{
    GraphQuery, NoteDetailDto, NoteSummaryDto, NotesQuery, SearchHitDto, SearchMode, SearchQuery,
    detail_dto,
};
use super::{
    ApiError, AppState, attachment_routes, auth, guard, history_routes, inbox_routes,
    mention_routes, run_read, tag_routes, task_routes, template_routes, write_routes,
};

#[derive(RustEmbed)]
#[folder = "../mica-web/dist/"]
struct Assets;

/// Build the axum router for the web panel and JSON API.
pub(crate) fn router(state: Arc<AppState>) -> Router {
    let notes = get(api_notes);
    let create_note = write_routes::api_create_note;
    let note = get(api_note);
    let patch_note = write_routes::api_patch_note;
    let delete_note = write_routes::api_delete_note;
    Router::new()
        .route("/api/auth/me", get(auth::api_me))
        .route("/api/auth/login", post(auth::api_login))
        .route("/api/auth/logout", post(auth::api_logout))
        .route("/api/notes", notes.post(create_note))
        .route(
            "/api/note/{*path}",
            note.patch(patch_note).delete(delete_note),
        )
        .route("/api/trash", get(api_list_trash))
        .route("/api/trash/empty", post(write_routes::api_empty_trash))
        .route("/api/trash/{id}", delete(write_routes::api_purge_trash))
        .route(
            "/api/trash/{id}/restore",
            post(write_routes::api_restore_trash),
        )
        .route("/api/rename", post(write_routes::api_rename))
        .route("/api/rename-title", post(write_routes::api_rename_title))
        .route(
            "/api/folders/{*path}",
            delete(write_routes::api_delete_folder),
        )
        .route("/api/move", post(write_routes::api_move))
        .route(
            "/api/inbox",
            get(inbox_routes::api_list_inbox).post(inbox_routes::api_capture_inbox),
        )
        .route(
            "/api/inbox/{id}/promote",
            post(inbox_routes::api_promote_inbox),
        )
        .route("/api/search", get(api_search))
        .route("/api/tasks", get(task_routes::api_list_tasks))
        .route("/api/tasks/toggle", post(task_routes::api_toggle_task))
        .route("/api/tags", get(api_tags))
        .route("/api/tags/details", get(api_tag_details))
        .route(
            "/api/templates",
            get(template_routes::api_list_templates).post(template_routes::api_save_template),
        )
        .route(
            "/api/templates/new",
            post(template_routes::api_create_template),
        )
        .route(
            "/api/templates/copy",
            post(template_routes::api_copy_template),
        )
        .route(
            "/api/templates/{*name}",
            get(template_routes::api_get_template)
                .put(template_routes::api_update_template)
                .delete(template_routes::api_delete_template),
        )
        .route("/api/tags/rename", post(tag_routes::api_rename_tag))
        .route("/api/tags/merge", post(tag_routes::api_merge_tags))
        .route("/api/tags/{*tag}", delete(tag_routes::api_delete_tag))
        .route("/api/graph", get(api_graph))
        .route("/api/audit", get(api_audit))
        .route("/api/reindex", post(api_reindex))
        .route("/api/index", get(api_index))
        .route(
            "/api/config",
            get(api_get_config).put(write_routes::api_put_config),
        )
        .route(
            "/api/attachments",
            get(attachment_routes::api_list_attachments)
                .post(attachment_routes::api_upload_attachment)
                .layer(DefaultBodyLimit::max(50 * 1024 * 1024)),
        )
        .route(
            "/api/attachments/cleanup-orphans",
            post(attachment_routes::api_cleanup_orphans),
        )
        .route(
            "/api/attachments/{*path}",
            delete(attachment_routes::api_delete_attachment),
        )
        .route("/api/asset/{*path}", get(attachment_routes::api_get_asset))
        .route(
            "/api/history/status",
            get(history_routes::api_history_status),
        )
        .route("/api/history/init", post(history_routes::api_history_init))
        .route(
            "/api/history/note/{*path}",
            get(history_routes::api_note_history),
        )
        .route(
            "/api/history/rev/{rev}/{*path}",
            get(history_routes::api_note_revision),
        )
        .route(
            "/api/history/restore/{rev}/{*path}",
            post(history_routes::api_restore_revision),
        )
        .route(
            "/api/mentions/{*path}",
            get(mention_routes::api_list_mentions),
        )
        .route(
            "/api/mentions/link/{*path}",
            post(mention_routes::api_link_mention),
        )
        .merge(super::batch_d_routes::routes())
        .fallback(static_handler)
        .layer(axum::middleware::from_fn_with_state(
            Arc::clone(&state),
            auth::require_auth,
        ))
        .layer(axum::middleware::from_fn_with_state(
            Arc::clone(&state),
            guard::host_origin_guard,
        ))
        .with_state(state)
}

fn normalize_tag(tag: Option<String>) -> Option<String> {
    tag.map(|value| strip_tag_prefix(&value).to_owned())
        .filter(|value| !value.is_empty())
}

async fn api_notes(
    State(state): State<Arc<AppState>>,
    Query(query): Query<NotesQuery>,
) -> Result<Json<Vec<NoteSummaryDto>>, ApiError> {
    let filter = note_filter(&query)?;
    let notes = run_read(&state, move |_store, index, _config| {
        let summaries = list_notes(index, &filter)?;
        Ok(summaries
            .iter()
            .map(|summary| NoteSummaryDto::from_summary(index, summary))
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
        favorite: query.favorite,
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
    let detail = run_read(&state, move |store, index, _config| {
        get_note_detail(index, store, &id)
    })
    .await?
    .ok_or_else(|| ApiError::not_found("note not found"))?;
    Ok(Json(detail_dto(detail)))
}

async fn api_search(
    State(state): State<Arc<AppState>>,
    Query(query): Query<SearchQuery>,
    RawQuery(raw): RawQuery,
) -> Result<Json<Vec<SearchHitDto>>, ApiError> {
    let text = query.q.unwrap_or_default();
    let limit = query.limit.unwrap_or(20);
    let tags = query_tags(raw.as_deref().unwrap_or_default());
    let mode = query.mode.unwrap_or_default();
    let hits = if mode == SearchMode::Tag || is_tag_query(&text) {
        let filter = NoteFilter {
            tags_all: tags,
            ..NoteFilter::default()
        };
        run_read(&state, move |_store, index, _config| {
            let hits = search_by_tag(index, &text, &filter, limit)?;
            Ok(hits.into_iter().map(SearchHitDto::from_fts).collect())
        })
        .await?
    } else {
        match mode {
            SearchMode::Fts => {
                let filter = NoteFilter {
                    tags_all: tags,
                    ..NoteFilter::default()
                };
                run_read(&state, move |store, index, config| {
                    let options = SearchOptions {
                        aliases: config.search.aliases,
                        tags: config.search.tags,
                        attachments: config.search.attachments,
                    };
                    let hits = search_notes_with_options(
                        index,
                        Some(store),
                        &text,
                        &filter,
                        limit,
                        options,
                    )?;
                    Ok(hits.into_iter().map(SearchHitDto::from_fts).collect())
                })
                .await?
            }
            SearchMode::Fuzzy => run_fuzzy(&state, text, tags, limit).await?,
            SearchMode::Tag => Vec::new(),
        }
    };
    Ok(Json(hits))
}

fn query_tags(raw: &str) -> Vec<String> {
    let mut tags = Vec::new();
    for pair in raw.split('&') {
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        let key = decode_query_component(key);
        let value = decode_query_component(value);
        if key == "tag" {
            if let Some(tag) = normalize_tag(Some(value)) {
                tags.push(tag);
            }
        } else if key == "tags" {
            for part in value.split(',') {
                if let Some(tag) = normalize_tag(Some(part.to_owned())) {
                    tags.push(tag);
                }
            }
        }
    }
    tags
}

fn decode_query_component(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        match bytes[index] {
            b'+' => {
                out.push(b' ');
                index += 1;
            }
            b'%' if index + 2 < bytes.len() => {
                let hex = |byte: u8| match byte {
                    b'0'..=b'9' => Some(byte - b'0'),
                    b'a'..=b'f' => Some(byte - b'a' + 10),
                    b'A'..=b'F' => Some(byte - b'A' + 10),
                    _ => None,
                };
                if let (Some(high), Some(low)) = (hex(bytes[index + 1]), hex(bytes[index + 2])) {
                    out.push((high << 4) | low);
                    index += 3;
                } else {
                    out.push(bytes[index]);
                    index += 1;
                }
            }
            byte => {
                out.push(byte);
                index += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

async fn run_fuzzy(
    state: &AppState,
    text: String,
    tags: Vec<String>,
    limit: usize,
) -> Result<Vec<SearchHitDto>, ApiError> {
    run_read(state, move |_store, index, config| {
        let fetch = if tags.is_empty() { limit } else { usize::MAX };
        let options = SearchOptions {
            aliases: config.search.aliases,
            tags: config.search.tags,
            attachments: config.search.attachments,
        };
        let matches = fuzzy_find_with_options(index, &text, fetch, options)?;
        Ok(matches
            .into_iter()
            .filter(|hit| tags.iter().all(|tag| hit.note.tags.contains(tag)))
            .take(limit)
            .map(SearchHitDto::from_fuzzy)
            .collect())
    })
    .await
}

async fn api_tag_details(
    State(state): State<Arc<AppState>>,
) -> Result<Json<Vec<TagMetadata>>, ApiError> {
    let tags = run_read(&state, |_store, index, _config| {
        list_tags_with_metadata(index)
    })
    .await?;
    Ok(Json(tags))
}

async fn api_tags(
    State(state): State<Arc<AppState>>,
) -> Result<Json<BTreeMap<String, usize>>, ApiError> {
    let tags = run_read(&state, |_store, index, _config| {
        let counts = list_tags(index)?;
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
    let scope = match query
        .scope
        .as_deref()
        .map(str::trim)
        .filter(|raw| !raw.is_empty())
    {
        None | Some("local") => GraphScope::Local,
        Some("global") => GraphScope::Global,
        Some(other) => {
            return Err(ApiError::bad_request(format!(
                "invalid graph scope: {other} (expected local or global)"
            )));
        }
    };
    let options = GraphOptions {
        center,
        depth: query.depth,
        include_unresolved: query.include_unresolved.unwrap_or(false),
        scope,
        limit: query.limit,
    };
    let graph = run_read(&state, move |_store, index, _config| {
        export_graph(index, &options)
    })
    .await?;
    Ok(Json(graph))
}

async fn api_audit(
    State(state): State<Arc<AppState>>,
) -> Result<Json<mica_core::AuditReport>, ApiError> {
    let report = run_read(&state, |store, index, _config| audit_vault(index, store)).await?;
    Ok(Json(report))
}

/// `GET /api/trash`: list trash entries, newest first.
async fn api_list_trash(
    State(state): State<Arc<AppState>>,
) -> Result<Json<Vec<TrashEntry>>, ApiError> {
    let (entries, diagnostics) = run_read(&state, |store, _index, _config| {
        list_trash_with_diagnostics(store)
    })
    .await?;
    for diagnostic in &diagnostics {
        eprintln!(
            "mica: diagnostic: {}: {}",
            diagnostic.path, diagnostic.message
        );
    }
    Ok(Json(entries))
}

/// `POST /api/reindex`: rebuild the index atomically from disk and return the report.
async fn api_reindex(State(state): State<Arc<AppState>>) -> Result<Json<SyncReport>, ApiError> {
    let vault = Arc::clone(&state.vault);
    let report = tokio::task::spawn_blocking(move || vault.rebuild_atomic())
        .await
        .map_err(|err| ApiError::internal(format!("reindex task failed: {err}")))?
        .map_err(ApiError::from)?;
    Ok(Json(report))
}

/// `GET /api/index`: snapshot of the live index status.
async fn api_index(State(state): State<Arc<AppState>>) -> Result<Json<IndexStatus>, ApiError> {
    let vault = Arc::clone(&state.vault);
    let status = tokio::task::spawn_blocking(move || vault.index_status())
        .await
        .map_err(|err| ApiError::internal(format!("index status task failed: {err}")))?
        .map_err(ApiError::from)?;
    Ok(Json(status))
}

/// `GET /api/config`: effective configuration with per-field source metadata.
async fn api_get_config(
    State(state): State<Arc<AppState>>,
) -> Result<Json<ResolvedVaultConfig>, ApiError> {
    let vault = Arc::clone(&state.vault);
    let resolved = tokio::task::spawn_blocking(move || vault.resolved_config())
        .await
        .map_err(|err| ApiError::internal(format!("config task failed: {err}")))?
        .map_err(ApiError::from)?;
    Ok(Json(resolved))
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
