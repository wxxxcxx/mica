//! HTTP routes for listing, reading and saving note templates.

use std::sync::Arc;

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path as AxumPath, State};
use axum::http::StatusCode;
use mica_core::{
    NoteId, TemplateDetail, TemplateInfo, TrashDeleteReport, copy_template, create_template,
    delete_template, get_template, list_templates_with_diagnostics, save_note_as_template,
    update_template,
};
use serde::Deserialize;

use super::write_routes::parse_json;
use super::{ApiError, AppState, run_read, run_write};

/// `GET /api/templates`: list template metadata sorted by name.
pub(super) async fn api_list_templates(
    State(state): State<Arc<AppState>>,
) -> Result<Json<Vec<TemplateInfo>>, ApiError> {
    let (templates, diagnostics) = run_read(&state, |store, _index, config| {
        list_templates_with_diagnostics(store, config)
    })
    .await?;
    for diagnostic in &diagnostics {
        eprintln!(
            "mica: diagnostic: {}: {}",
            diagnostic.path, diagnostic.message
        );
    }
    Ok(Json(templates))
}

/// `GET /api/templates/{*name}`: read one template with raw content.
pub(super) async fn api_get_template(
    State(state): State<Arc<AppState>>,
    AxumPath(raw_name): AxumPath<String>,
) -> Result<Json<TemplateDetail>, ApiError> {
    let name = raw_name.trim_start_matches('/').to_owned();
    let detail = run_read(&state, move |store, _index, config| {
        get_template(store, config, &name)
    })
    .await?;
    Ok(Json(detail))
}

/// `DELETE /api/templates/{*name}`: move a template into the vault trash.
pub(super) async fn api_delete_template(
    State(state): State<Arc<AppState>>,
    AxumPath(raw_name): AxumPath<String>,
) -> Result<Json<TrashDeleteReport>, ApiError> {
    let name = raw_name.trim_start_matches('/').to_owned();
    let report = run_write(&state, move |store, index, config| {
        delete_template(store, index, config, &name)
    })
    .await?;
    Ok(Json(report))
}

/// Request body for `POST /api/templates/new`.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct CreateBlankTemplateRequest {
    name: String,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    content: Option<String>,
}

/// Request body for `PUT /api/templates/{*name}`.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct UpdateTemplateRequest {
    content: String,
    #[serde(default)]
    description: Option<String>,
}

/// Request body for `POST /api/templates/copy`.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct CopyTemplateRequest {
    from: String,
    name: String,
}

/// `POST /api/templates/new`: create a blank or supplied-content template.
pub(super) async fn api_create_template(
    State(state): State<Arc<AppState>>,
    payload: Result<Json<CreateBlankTemplateRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<TemplateInfo>), ApiError> {
    let request = parse_json(payload)?;
    let info = run_write(&state, move |store, _index, config| {
        create_template(
            store,
            config,
            &request.name,
            request.content.as_deref(),
            request.description.as_deref(),
        )
    })
    .await?;
    Ok((StatusCode::CREATED, Json(info)))
}

/// `PUT /api/templates/{*name}`: replace template content.
pub(super) async fn api_update_template(
    State(state): State<Arc<AppState>>,
    AxumPath(raw_name): AxumPath<String>,
    payload: Result<Json<UpdateTemplateRequest>, JsonRejection>,
) -> Result<Json<TemplateDetail>, ApiError> {
    let request = parse_json(payload)?;
    let name = raw_name.trim_start_matches('/').to_owned();
    let detail = run_write(&state, move |store, _index, config| {
        update_template(
            store,
            config,
            &name,
            &request.content,
            request.description.as_deref(),
        )
    })
    .await?;
    Ok(Json(detail))
}

/// `POST /api/templates/copy`: duplicate one template under a new name.
pub(super) async fn api_copy_template(
    State(state): State<Arc<AppState>>,
    payload: Result<Json<CopyTemplateRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<TemplateInfo>), ApiError> {
    let request = parse_json(payload)?;
    let info = run_write(&state, move |store, _index, config| {
        copy_template(store, config, &request.from, &request.name)
    })
    .await?;
    Ok((StatusCode::CREATED, Json(info)))
}

/// Request body for `POST /api/templates`.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct CreateTemplateRequest {
    from_note: String,
    name: String,
}

/// `POST /api/templates`: save an existing note as a template.
pub(super) async fn api_save_template(
    State(state): State<Arc<AppState>>,
    payload: Result<Json<CreateTemplateRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<TemplateInfo>), ApiError> {
    let request = parse_json(payload)?;
    let CreateTemplateRequest { from_note, name } = request;
    let id = parse_note_id(&from_note)?;
    let info = run_write(&state, move |store, _index, config| {
        save_note_as_template(store, config, &id, &name)
    })
    .await?;
    Ok((StatusCode::CREATED, Json(info)))
}

fn parse_note_id(raw: &str) -> Result<NoteId, ApiError> {
    let id = NoteId::new(raw.trim().to_owned())
        .map_err(|_| ApiError::bad_request(format!("invalid from_note: {raw}")))?;
    if !id.as_str().to_ascii_lowercase().ends_with(".md") {
        return Err(ApiError::bad_request(format!("invalid from_note: {raw}")));
    }
    Ok(id)
}
