//! HTTP routes for inbox quick capture, grouped listing and promotion.

use std::sync::Arc;

use axum::Json;
use axum::body::Bytes;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path as AxumPath, State};
use axum::http::StatusCode;
use mica_core::{
    InboxCaptureRequest, InboxDateGroup, InboxItem, InboxPromoteReport, InboxPromoteRequest,
    capture_inbox_note, list_inbox_groups, promote_inbox_note,
};

use super::write_routes::parse_json;
use super::{ApiError, AppState, run_read, run_write};

/// `POST /api/inbox`: capture a note into `inbox/` with `201 Created`.
pub(super) async fn api_capture_inbox(
    State(state): State<Arc<AppState>>,
    payload: Result<Json<InboxCaptureRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<InboxItem>), ApiError> {
    let request = parse_json(payload)?;
    let item = run_write(&state, move |store, index, config| {
        capture_inbox_note(store, index, config, &request)
    })
    .await?;
    Ok((StatusCode::CREATED, Json(item)))
}

/// `GET /api/inbox`: list inbox notes grouped by date, newest first.
pub(super) async fn api_list_inbox(
    State(state): State<Arc<AppState>>,
) -> Result<Json<Vec<InboxDateGroup>>, ApiError> {
    let groups = run_read(&state, |_store, index, _config| {
        Ok(list_inbox_groups(index))
    })
    .await?;
    Ok(Json(groups))
}

/// `POST /api/inbox/{id}/promote`: move an inbox note into the vault.
///
/// An empty body is accepted and treated as the default promote request.
pub(super) async fn api_promote_inbox(
    State(state): State<Arc<AppState>>,
    AxumPath(raw_id): AxumPath<String>,
    body: Bytes,
) -> Result<Json<InboxPromoteReport>, ApiError> {
    let request = parse_promote_body(&body)?;
    let report = run_write(&state, move |store, index, config| {
        promote_inbox_note(store, index, config, &raw_id, &request)
    })
    .await?;
    Ok(Json(report))
}

fn parse_promote_body(body: &[u8]) -> Result<InboxPromoteRequest, ApiError> {
    if body.iter().all(|byte| byte.is_ascii_whitespace()) {
        return Ok(InboxPromoteRequest::default());
    }
    serde_json::from_slice::<InboxPromoteRequest>(body)
        .map_err(|err| ApiError::bad_request(format!("invalid request body: {err}")))
}
