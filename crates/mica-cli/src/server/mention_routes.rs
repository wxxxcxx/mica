//! HTTP routes for unlinked mention detection and conversion.

use std::sync::Arc;

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path as AxumPath, State};
use mica_core::{
    LinkMentionReport, NoteId, Span, UnlinkedMention, find_unlinked_mentions, link_mention,
};
use serde::Deserialize;

use super::write_routes::parse_json;
use super::{ApiError, AppState, run_read, run_write};

/// Request body for `POST /api/mentions/link/{*path}`.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct LinkMentionRequest {
    source_id: String,
    span: Span,
}

fn parse_note_path(raw_path: &str) -> Result<NoteId, ApiError> {
    NoteId::new(raw_path.trim_start_matches('/')).map_err(ApiError::from)
}

/// `GET /api/mentions/{*path}`: unlinked mentions pointing at one note.
pub(super) async fn api_list_mentions(
    State(state): State<Arc<AppState>>,
    AxumPath(raw_path): AxumPath<String>,
) -> Result<Json<Vec<UnlinkedMention>>, ApiError> {
    let target_id = parse_note_path(&raw_path)?;
    let mentions = run_read(&state, move |store, index, _config| {
        find_unlinked_mentions(index, store, &target_id)
    })
    .await?;
    Ok(Json(mentions))
}

/// `POST /api/mentions/link/{*path}`: convert one mention in `source_id` to a wiki link.
pub(super) async fn api_link_mention(
    State(state): State<Arc<AppState>>,
    AxumPath(raw_path): AxumPath<String>,
    payload: Result<Json<LinkMentionRequest>, JsonRejection>,
) -> Result<Json<LinkMentionReport>, ApiError> {
    let target_id = parse_note_path(&raw_path)?;
    let request = parse_json(payload)?;
    let source_id = NoteId::new(request.source_id)?;
    let span = request.span;
    let report = run_write(&state, move |store, index, _config| {
        link_mention(store, index, &target_id, &source_id, span)
    })
    .await?;
    Ok(Json(report))
}
