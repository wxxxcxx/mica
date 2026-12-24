//! HTTP routes for vault-wide task listing and toggling.

use std::sync::Arc;

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Query, State};
use mica_core::{NoteId, TaskFilter, TaskRecord, TaskToggleReport, list_tasks, toggle_note_task};
use serde::Deserialize;

use super::write_routes::parse_json;
use super::{ApiError, AppState, run_read, run_write};

/// Query parameters for `GET /api/tasks`.
#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct TaskListQuery {
    checked: Option<bool>,
    tag: Option<String>,
    #[serde(alias = "note_id")]
    note: Option<String>,
}

/// Request body for `POST /api/tasks/toggle`.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct TaskToggleRequest {
    note_id: String,
    index: usize,
    checked: Option<bool>,
}

/// `GET /api/tasks`: list task items with optional filters.
pub(super) async fn api_list_tasks(
    State(state): State<Arc<AppState>>,
    Query(query): Query<TaskListQuery>,
) -> Result<Json<Vec<TaskRecord>>, ApiError> {
    let note_id = match query
        .note
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
    {
        Some(raw) => Some(NoteId::new(raw.to_owned()).map_err(ApiError::from)?),
        None => None,
    };
    let filter = TaskFilter {
        checked: query.checked,
        note_id,
        tag: query.tag.map(|tag| tag.trim_start_matches('#').to_owned()),
    };
    let tasks = run_read(&state, move |_store, index, _config| {
        list_tasks(index, &filter)
    })
    .await?;
    Ok(Json(tasks))
}

/// `POST /api/tasks/toggle`: toggle one task checkbox.
pub(super) async fn api_toggle_task(
    State(state): State<Arc<AppState>>,
    payload: Result<Json<TaskToggleRequest>, JsonRejection>,
) -> Result<Json<TaskToggleReport>, ApiError> {
    let request = parse_json(payload)?;
    let note_id = NoteId::new(request.note_id).map_err(ApiError::from)?;
    let index = request.index;
    let checked = request.checked;
    let result = run_write(&state, move |store, index_handle, _config| {
        let checked = toggle_note_task(store, index_handle, &note_id, index, checked)?;
        Ok(TaskToggleReport {
            note_id,
            index,
            checked,
        })
    })
    .await?;
    Ok(Json(result))
}
