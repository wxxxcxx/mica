//! HTTP routes for Batch D: favorites, duplicates, activity, folder icons, inbox archive and audit repair.

use std::sync::Arc;

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path as AxumPath, Query, State};
use axum::routing::{get, post, put};
use mica_core::{
    ActivityEvent, FolderIconEntry, FolderInfo, MoveReport, NoteId, RepairReport, TemplateLocale,
    activity_events, archive_inbox_note, duplicate_note, list_folder_icons,
    list_folders_with_icons, repair_issue_with_hash, set_favorite, set_folder_icon,
    unarchive_inbox_note,
};
use serde::Deserialize;

use super::dto::NoteSummaryDto;
use super::write_routes::{api_create_folder, parse_json};
use super::{ApiError, AppState, run_read, run_write};

pub(super) fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/notes/{*rest}", post(api_note_action))
        .route("/api/activity", get(api_activity))
        .route(
            "/api/folders",
            get(api_list_folders).post(api_create_folder),
        )
        .route("/api/folders/icons", get(api_folder_icons))
        .route("/api/folders/tree", get(api_folder_tree))
        .route("/api/folders/icon", put(api_set_folder_icon))
        .route("/api/inbox/{id}/archive", post(api_archive_inbox))
        .route("/api/inbox/{id}/unarchive", post(api_unarchive_inbox))
        .route("/api/audit/repair", post(api_repair_audit))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct FolderListQuery {
    #[serde(default)]
    icons: Option<bool>,
}

async fn api_list_folders(
    State(state): State<Arc<AppState>>,
    Query(query): Query<FolderListQuery>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if query.icons.unwrap_or(false) {
        let folders = run_read(&state, |store, _index, _config| {
            list_folders_with_icons(store)
        })
        .await?;
        return Ok(Json(
            serde_json::to_value(folders).map_err(|err| ApiError::internal(err.to_string()))?,
        ));
    }
    let folders = run_read(&state, |store, _index, _config| store.list_folders()).await?;
    Ok(Json(
        serde_json::to_value(folders).map_err(|err| ApiError::internal(err.to_string()))?,
    ))
}

async fn api_folder_icons(
    State(state): State<Arc<AppState>>,
) -> Result<Json<std::collections::BTreeMap<String, String>>, ApiError> {
    let icons = run_read(&state, |store, _index, _config| list_folder_icons(store)).await?;
    Ok(Json(icons))
}

async fn api_folder_tree(
    State(state): State<Arc<AppState>>,
) -> Result<Json<Vec<FolderInfo>>, ApiError> {
    let folders = run_read(&state, |store, _index, _config| {
        list_folders_with_icons(store)
    })
    .await?;
    Ok(Json(folders))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct FavoriteRequest {
    favorite: bool,
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct DuplicateRequest {
    #[serde(default)]
    locale: Option<String>,
}

async fn api_note_action(
    State(state): State<Arc<AppState>>,
    AxumPath(rest): AxumPath<String>,
    body: Bytes,
) -> Result<Json<NoteSummaryDto>, ApiError> {
    let raw = rest.trim_start_matches('/');
    let (id_raw, action) = raw.rsplit_once('/').ok_or_else(|| {
        ApiError::bad_request("note action path must end with /favorite or /duplicate")
    })?;
    let id = NoteId::new(id_raw.to_owned())
        .map_err(|err| ApiError::bad_request(format!("invalid note id: {err}")))?;
    match action {
        "favorite" => {
            let request: FavoriteRequest = serde_json::from_slice(&body)
                .map_err(|err| ApiError::bad_request(format!("invalid request body: {err}")))?;
            let summary = run_write(&state, move |store, index, config| {
                set_favorite(store, index, config, &id, request.favorite)
            })
            .await?;
            Ok(Json(NoteSummaryDto::from_summary_and_links(
                &summary,
                Vec::new(),
            )))
        }
        "duplicate" => {
            let request: DuplicateRequest = if body.iter().all(|byte| byte.is_ascii_whitespace()) {
                DuplicateRequest::default()
            } else {
                serde_json::from_slice(&body)
                    .map_err(|err| ApiError::bad_request(format!("invalid request body: {err}")))?
            };
            let locale = match request
                .locale
                .as_deref()
                .map(str::trim)
                .filter(|v| !v.is_empty())
            {
                Some(raw) => {
                    let lower = raw.to_ascii_lowercase();
                    if lower.starts_with("zh") {
                        Some(TemplateLocale::Zh)
                    } else if lower.starts_with("en") {
                        Some(TemplateLocale::En)
                    } else {
                        return Err(ApiError::bad_request(format!(
                            "invalid locale: {raw} (expected en or zh)"
                        )));
                    }
                }
                None => None,
            };
            let summary = run_write(&state, move |store, index, config| {
                duplicate_note(store, index, config, &id, locale)
            })
            .await?;
            Ok(Json(NoteSummaryDto::from_summary_and_links(
                &summary,
                Vec::new(),
            )))
        }
        other => Err(ApiError::not_found(format!("unknown note action: {other}"))),
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct ActivityQuery {
    #[serde(default)]
    limit: Option<usize>,
}

async fn api_activity(
    State(state): State<Arc<AppState>>,
    Query(query): Query<ActivityQuery>,
) -> Result<Json<Vec<ActivityEvent>>, ApiError> {
    let limit = query.limit.unwrap_or(50).min(1000);
    let events = run_read(&state, move |store, index, _config| {
        activity_events(store, index, limit)
    })
    .await?;
    Ok(Json(events))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct SetFolderIconRequest {
    path: String,
    #[serde(default)]
    icon: Option<String>,
}

async fn api_set_folder_icon(
    State(state): State<Arc<AppState>>,
    payload: Result<Json<SetFolderIconRequest>, JsonRejection>,
) -> Result<Json<FolderIconEntry>, ApiError> {
    let request = parse_json(payload)?;
    let entry = run_write(&state, move |store, _index, _config| {
        set_folder_icon(store, &request.path, request.icon.as_deref())
    })
    .await?;
    Ok(Json(entry))
}

async fn api_archive_inbox(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
) -> Result<Json<MoveReport>, ApiError> {
    let report = run_write(&state, move |store, index, _config| {
        archive_inbox_note(store, index, &id)
    })
    .await?;
    Ok(Json(report))
}

async fn api_unarchive_inbox(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
) -> Result<Json<MoveReport>, ApiError> {
    let report = run_write(&state, move |store, index, _config| {
        unarchive_inbox_note(store, index, &id)
    })
    .await?;
    Ok(Json(report))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct RepairAuditRequest {
    issue_id: String,
    action: String,
    #[serde(default)]
    expected_hash: Option<String>,
}

async fn api_repair_audit(
    State(state): State<Arc<AppState>>,
    payload: Result<Json<RepairAuditRequest>, JsonRejection>,
) -> Result<Json<RepairReport>, ApiError> {
    let request = parse_json(payload)?;
    let report = run_write(&state, move |store, index, config| {
        repair_issue_with_hash(
            store,
            index,
            config,
            &request.issue_id,
            &request.action,
            request.expected_hash.as_deref(),
        )
    })
    .await?;
    Ok(Json(report))
}
