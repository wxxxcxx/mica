//! HTTP write routes backed by the safe `mica_core::edit` operations.

use std::sync::Arc;

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path as AxumPath, State};
use axum::http::StatusCode;
use mica_core::{
    CreateNoteOptions, FrontmatterFormat, MicaError, NoteId, ResolvedVaultConfig,
    TrashDeleteReport, TrashEmptyReport, TrashEntry, TrashRestoreReport, VaultConfigPatch,
    append_note_body, create_note, empty_trash, get_note_detail, patch_frontmatter, plan_rename,
    purge_trash_entry, rename_note, restore_trash_entry, toggle_note_task, trash_note,
};

use super::dto::{
    CreateNoteRequest, NoteDetailDto, NoteSummaryDto, PatchNoteRequest, RenameRequest,
    RenameResponse, detail_dto,
};
use super::{ApiError, AppState, run_write};

fn parse_md_note_id(raw: &str, field: &str) -> Result<NoteId, ApiError> {
    crate::commands::parse_note_id(raw)
        .map_err(|err| ApiError::bad_request(format!("invalid {field}: {}", err.message())))
}

fn parse_format(raw: &str) -> Result<FrontmatterFormat, ApiError> {
    crate::commands::new::parse_format(raw)
        .map_err(|_| ApiError::bad_request(format!("invalid format: {raw}")))
}

fn parse_json<T>(payload: Result<Json<T>, JsonRejection>) -> Result<T, ApiError> {
    payload
        .map(|Json(value)| value)
        .map_err(|err| ApiError::bad_request(format!("invalid request body: {err}")))
}

/// `POST /api/notes`: create a note and return its summary with `201 Created`.
pub(super) async fn api_create_note(
    State(state): State<Arc<AppState>>,
    payload: Result<Json<CreateNoteRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<NoteSummaryDto>), ApiError> {
    let request = parse_json(payload)?;
    let path = match request.path.as_deref() {
        Some(raw) => Some(parse_md_note_id(raw, "path")?),
        None => None,
    };
    let format = match request.format.as_deref() {
        Some(raw) => Some(parse_format(raw)?),
        None => None,
    };
    let options = CreateNoteOptions {
        title: request.title,
        path,
        folder: request.folder,
        tags: request.tags,
        aliases: request.aliases,
        format,
        body: request.body,
        date: request.date,
    };
    let summary = run_write(&state, move |store, index, config| {
        let summary = create_note(store, index, config, &options)?;
        Ok(NoteSummaryDto::from_summary(index, &summary))
    })
    .await?;
    Ok((StatusCode::CREATED, Json(summary)))
}

/// `PATCH /api/note/{*path}`: patch frontmatter, toggle a task and/or append body.
pub(super) async fn api_patch_note(
    State(state): State<Arc<AppState>>,
    AxumPath(raw_path): AxumPath<String>,
    payload: Result<Json<PatchNoteRequest>, JsonRejection>,
) -> Result<Json<NoteDetailDto>, ApiError> {
    let request = parse_json(payload)?;
    let id = parse_md_note_id(raw_path.trim_start_matches('/'), "path")?;
    let patch = request.frontmatter.unwrap_or_default();
    let patch_active = crate::commands::edit::patch_is_active(&patch);
    let append = request.append.filter(|text| !text.is_empty());
    let task = request.toggle_task;
    if !patch_active && task.is_none() && append.is_none() {
        return Err(ApiError::bad_request(
            "no edits requested; provide frontmatter, toggle_task or append",
        ));
    }
    let detail = run_write(&state, move |store, index, config| {
        if let Some(task) = &task {
            crate::commands::edit::validate_task_index(store, &id, task.index)?;
        }
        if patch_active {
            patch_frontmatter(store, index, config, &id, &patch)?;
        }
        if let Some(task) = &task {
            toggle_note_task(store, index, &id, task.index, task.checked)?;
        }
        if let Some(text) = &append {
            append_note_body(store, index, &id, text)?;
        }
        let detail = get_note_detail(index, store, &id)?
            .ok_or_else(|| MicaError::NoteNotFound(id.clone()))?;
        Ok(detail_dto(detail))
    })
    .await?;
    Ok(Json(detail))
}

/// `DELETE /api/note/{*path}`: move a note into the trash without rewriting backlinks.
pub(super) async fn api_delete_note(
    State(state): State<Arc<AppState>>,
    AxumPath(raw_path): AxumPath<String>,
) -> Result<Json<TrashDeleteReport>, ApiError> {
    let id = parse_md_note_id(raw_path.trim_start_matches('/'), "path")?;
    let report = run_write(&state, move |store, index, _config| {
        trash_note(store, index, &id)
    })
    .await?;
    Ok(Json(report))
}

/// `POST /api/trash/{id}/restore`: restore one trashed note or folder.
pub(super) async fn api_restore_trash(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
) -> Result<Json<TrashRestoreReport>, ApiError> {
    let report = run_write(&state, move |store, index, _config| {
        restore_trash_entry(store, index, &id)
    })
    .await?;
    Ok(Json(report))
}

/// `DELETE /api/trash/{id}`: permanently delete one trash entry.
pub(super) async fn api_purge_trash(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
) -> Result<Json<TrashEntry>, ApiError> {
    let entry = run_write(&state, move |store, _index, _config| {
        purge_trash_entry(store, &id)
    })
    .await?;
    Ok(Json(entry))
}

/// `POST /api/trash/empty`: permanently delete every trash entry.
pub(super) async fn api_empty_trash(
    State(state): State<Arc<AppState>>,
) -> Result<Json<TrashEmptyReport>, ApiError> {
    let report = run_write(&state, |store, _index, _config| empty_trash(store)).await?;
    Ok(Json(report))
}

/// `POST /api/rename`: plan a rename (`dry_run: true`) or execute it.
pub(super) async fn api_rename(
    State(state): State<Arc<AppState>>,
    payload: Result<Json<RenameRequest>, JsonRejection>,
) -> Result<Json<RenameResponse>, ApiError> {
    let request = parse_json(payload)?;
    let from = parse_md_note_id(&request.from, "from")?;
    let to = parse_md_note_id(&request.to, "to")?;
    let dry_run = request.dry_run;
    let response = run_write(&state, move |store, index, _config| {
        if dry_run {
            index.sync(store)?;
            let plan = plan_rename(index, store, &from, &to)?;
            return Ok(RenameResponse::Plan(plan));
        }
        let report = rename_note(store, index, &from, &to)?;
        Ok(RenameResponse::Report(report))
    })
    .await?;
    Ok(Json(response))
}

/// `PUT /api/config`: persist a partial config patch and atomically reload the vault.
pub(super) async fn api_put_config(
    State(state): State<Arc<AppState>>,
    payload: Result<Json<VaultConfigPatch>, JsonRejection>,
) -> Result<Json<ResolvedVaultConfig>, ApiError> {
    let patch = parse_json(payload)?;
    let vault = Arc::clone(&state.vault);
    let resolved = tokio::task::spawn_blocking(move || vault.update_config(patch))
        .await
        .map_err(|err| ApiError::internal(format!("config update task failed: {err}")))?
        .map_err(ApiError::from)?;
    Ok(Json(resolved))
}
