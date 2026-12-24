//! HTTP routes for git-backed version history.

use std::sync::Arc;

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::StatusCode;
use mica_core::{
    HistoryCommit, HistoryRestoreReport, HistoryRevisionContent, HistoryStatus, NoteId,
    history_status, init_history, note_history, read_note_revision, restore_note_revision,
};
use serde::Deserialize;

use super::write_routes::parse_json;
use super::{ApiError, AppState, run_read, run_write};

/// Request body for `POST /api/history/restore/{rev}/{*path}`.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RestoreRevisionRequest {
    confirm: bool,
}

/// Query parameters for `GET /api/history/note/{*path}`.
#[derive(Debug, Default, Deserialize)]
pub(super) struct NoteHistoryQuery {
    limit: Option<usize>,
}

fn parse_note_id(raw: &str) -> Result<NoteId, ApiError> {
    let path = raw.trim_start_matches('/');
    NoteId::new(path).map_err(|err| ApiError::bad_request(format!("invalid note id: {err}")))
}

/// `GET /api/history/status`: version history status and runtime metadata.
pub(super) async fn api_history_status(
    State(state): State<Arc<AppState>>,
) -> Result<Json<HistoryStatus>, ApiError> {
    let (last_auto_commit_at, last_push_error) = {
        let runtime = state
            .history_runtime
            .lock()
            .map_err(|_| ApiError::internal("history runtime lock poisoned"))?;
        (
            runtime.last_auto_commit_at.clone(),
            runtime.last_push_error.clone(),
        )
    };
    let status = run_read(&state, move |store, _index, _config| {
        history_status(store.root(), last_auto_commit_at, last_push_error)
    })
    .await?;
    Ok(Json(status))
}

/// `POST /api/history/init`: initialize git history and return `201 Created`.
pub(super) async fn api_history_init(
    State(state): State<Arc<AppState>>,
) -> Result<(StatusCode, Json<HistoryStatus>), ApiError> {
    let status = run_write(&state, |store, _index, config| {
        init_history(store.root(), config)
    })
    .await?;
    Ok((StatusCode::CREATED, Json(status)))
}

/// `GET /api/history/note/{*path}`: commits touching one note.
pub(super) async fn api_note_history(
    State(state): State<Arc<AppState>>,
    AxumPath(raw_path): AxumPath<String>,
    Query(query): Query<NoteHistoryQuery>,
) -> Result<Json<Vec<HistoryCommit>>, ApiError> {
    let id = parse_note_id(&raw_path)?;
    let limit = query.limit.unwrap_or(50);
    let commits = run_read(&state, move |store, _index, _config| {
        note_history(store, &id, limit)
    })
    .await?;
    Ok(Json(commits))
}

/// `GET /api/history/rev/{rev}/{*path}`: note content at one revision.
pub(super) async fn api_note_revision(
    State(state): State<Arc<AppState>>,
    AxumPath((rev, raw_path)): AxumPath<(String, String)>,
) -> Result<Json<HistoryRevisionContent>, ApiError> {
    let id = parse_note_id(&raw_path)?;
    let content = run_read(&state, move |store, _index, _config| {
        read_note_revision(store, &id, &rev)
    })
    .await?;
    Ok(Json(content))
}

/// `POST /api/history/restore/{rev}/{*path}`: restore a note after two-step confirmation.
pub(super) async fn api_restore_revision(
    State(state): State<Arc<AppState>>,
    AxumPath((rev, raw_path)): AxumPath<(String, String)>,
    payload: Result<Json<RestoreRevisionRequest>, JsonRejection>,
) -> Result<Json<HistoryRestoreReport>, ApiError> {
    let request = parse_json(payload)?;
    if !request.confirm {
        return Err(ApiError::bad_request(
            "restore requires two-step confirmation: confirm must be true",
        ));
    }
    let id = parse_note_id(&raw_path)?;
    let report = run_write(&state, move |store, index, _config| {
        restore_note_revision(store, index, &id, &rev)
    })
    .await?;
    Ok(Json(report))
}
