//! HTTP write routes backed by the safe `mica_core::edit` operations.

use std::sync::Arc;

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path as AxumPath, State};
use axum::http::StatusCode;
use mica_core::{
    CreateNoteOptions, FolderReport, FrontmatterFormat, MicaError, NoteId, ResolvedVaultConfig,
    TrashDeleteReport, TrashEmptyReport, TrashEntry, TrashRestoreReport, VaultConfigPatch,
    apply_note_content, apply_note_edits_with_body, create_note_with_cursor_outcome, empty_trash, get_note_detail,
    move_entry, move_folder, note_detail_from_disk, plan_move_entry, plan_move_folder, plan_rename,
    purge_trash_entry, rename_note, rename_note_title, restore_trash_entry, trash_folder,
    trash_note,
};

use super::dto::{
    CreateFolderRequest, CreateNoteRequest, CreateNoteResponse, MoveRequest, MoveResponse,
    NoteDetailDto, NoteSummaryDto, PatchNoteRequest, RenameRequest, RenameResponse,
    RenameTitleRequest, detail_dto,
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

pub(super) fn parse_json<T>(payload: Result<Json<T>, JsonRejection>) -> Result<T, ApiError> {
    payload
        .map(|Json(value)| value)
        .map_err(|err| ApiError::bad_request(format!("invalid request body: {err}")))
}

/// `POST /api/notes`: create a note and return its summary with `201 Created`.
pub(super) async fn api_create_note(
    State(state): State<Arc<AppState>>,
    payload: Result<Json<CreateNoteRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<CreateNoteResponse>), ApiError> {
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
        cover: request.cover,
        icon: request.icon,
        template: request.template,
        clipboard: request.clipboard,
        locale: request.locale,
        tz_offset_minutes: request.tz_offset_minutes,
    };
    let response = run_write(&state, move |store, index, config| {
        let outcome = create_note_with_cursor_outcome(store, index, config, &options)?;
        let (summary, cursor_offset) = outcome.value;
        Ok(CreateNoteResponse {
            summary: NoteSummaryDto::from_summary(index, &summary),
            cursor_offset,
            index_warning: outcome.index_warning,
            warning: outcome.warning,
        })
    })
    .await?;
    Ok((StatusCode::CREATED, Json(response)))
}

/// `PATCH /api/note/{*path}`: patch frontmatter, toggle a task and/or append body.
pub(super) async fn api_patch_note(
    State(state): State<Arc<AppState>>,
    AxumPath(raw_path): AxumPath<String>,
    payload: Result<Json<PatchNoteRequest>, JsonRejection>,
) -> Result<Json<NoteDetailDto>, ApiError> {
    let request = parse_json(payload)?;
    let id = parse_md_note_id(raw_path.trim_start_matches('/'), "path")?;
    let expected_hash = request.expected_hash;
    let patch = request.frontmatter.unwrap_or_default();
    let patch_active = crate::commands::edit::patch_is_active(&patch);
    let body = request.body;
    let content = request.content;
    let append = request.append.filter(|text| !text.is_empty());
    let task = request.toggle_task;
    if content.is_some() && (patch_active || body.is_some() || task.is_some() || append.is_some()) {
        return Err(ApiError::bad_request(
            "content replaces the whole file and cannot be combined with other edits",
        ));
    }
    if !patch_active && body.is_none() && content.is_none() && task.is_none() && append.is_none() {
        return Err(ApiError::bad_request(
            "no edits requested; provide frontmatter, body, content, toggle_task or append",
        ));
    }
    let task_spec = task.as_ref().map(|task| (task.index, task.checked));
    let detail = run_write(&state, move |store, index, config| {
        if let Some(task) = &task {
            crate::commands::edit::validate_task_index(store, &id, task.index)?;
        }
        let outcome = match &content {
            Some(whole) => apply_note_content(
                store,
                index,
                config,
                &id,
                whole,
                expected_hash.as_deref(),
            )?,
            None => apply_note_edits_with_body(
                store,
                index,
                config,
                &id,
                patch_active.then_some(&patch),
                body.as_deref(),
                task_spec,
                append.as_deref(),
                expected_hash.as_deref(),
            )?,
        };
        let detail = if outcome.index_warning.is_some() {
            note_detail_from_disk(store, &id)?
        } else {
            get_note_detail(index, store, &id)?
                .ok_or_else(|| MicaError::NoteNotFound(id.clone()))?
        };
        let mut dto = detail_dto(detail);
        dto.index_warning = outcome.index_warning;
        dto.warning = outcome.warning;
        Ok(dto)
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

/// `POST /api/folders`: create a folder and return its normalized path.
pub(super) async fn api_create_folder(
    State(state): State<Arc<AppState>>,
    payload: Result<Json<CreateFolderRequest>, JsonRejection>,
) -> Result<(StatusCode, Json<FolderReport>), ApiError> {
    let request = parse_json(payload)?;
    let path = run_write(&state, move |store, _index, _config| {
        store.create_folder(&request.path)
    })
    .await?;
    Ok((StatusCode::CREATED, Json(FolderReport { path })))
}

/// `POST /api/move`: plan (`dry_run: true`) or execute moving a note or folder.
pub(super) async fn api_move(
    State(state): State<Arc<AppState>>,
    payload: Result<Json<MoveRequest>, JsonRejection>,
) -> Result<Json<MoveResponse>, ApiError> {
    let request = parse_json(payload)?;
    let response = run_write(&state, move |store, index, _config| {
        if request.dry_run {
            index.sync(store)?;
            let plan = plan_move_entry(index, store, &request.from, &request.to)?;
            return Ok(MoveResponse::Plan(plan));
        }
        let report = move_entry(store, index, &request.from, &request.to)?;
        Ok(MoveResponse::Report(report))
    })
    .await?;
    Ok(Json(response))
}

/// `POST /api/rename`: plan a rename (`dry_run: true`) or execute it.
///
/// Accepts note ids (`.md`) for backward-compatible single-note renames and
/// existing folder paths for folder renames with link rewriting.
pub(super) async fn api_rename(
    State(state): State<Arc<AppState>>,
    payload: Result<Json<RenameRequest>, JsonRejection>,
) -> Result<Json<RenameResponse>, ApiError> {
    let request = parse_json(payload)?;
    let dry_run = request.dry_run;
    if !request.from.trim().to_ascii_lowercase().ends_with(".md") {
        let response = run_write(&state, move |store, index, _config| {
            if store.existing_folder(&request.from).is_none() {
                return Err(MicaError::InvalidOperation(format!(
                    "invalid from: note id must end with .md or name an existing folder: {}",
                    request.from
                )));
            }
            if dry_run {
                index.sync(store)?;
                let plan = plan_move_folder(index, store, &request.from, &request.to)?;
                return Ok(RenameResponse::MovePlan(plan));
            }
            let report = move_folder(store, index, &request.from, &request.to)?;
            Ok(RenameResponse::MoveReport(report))
        })
        .await?;
        return Ok(Json(response));
    }
    let from = parse_md_note_id(&request.from, "from")?;
    let to = parse_md_note_id(&request.to, "to")?;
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

/// `POST /api/rename-title`: change only frontmatter title, keeping the file path.
pub(super) async fn api_rename_title(
    State(state): State<Arc<AppState>>,
    payload: Result<Json<RenameTitleRequest>, JsonRejection>,
) -> Result<Json<NoteSummaryDto>, ApiError> {
    let request = parse_json(payload)?;
    let id = parse_md_note_id(&request.path, "path")?;
    let title = request.title;
    let summary = run_write(&state, move |store, index, config| {
        rename_note_title(store, index, config, &id, &title)
    })
    .await?;
    Ok(Json(NoteSummaryDto::from_summary_and_links(
        &summary,
        Vec::new(),
    )))
}

/// `DELETE /api/folders/{*path}`: move a folder into the trash.
pub(super) async fn api_delete_folder(
    State(state): State<Arc<AppState>>,
    AxumPath(raw_path): AxumPath<String>,
) -> Result<Json<TrashDeleteReport>, ApiError> {
    let path = raw_path.trim_start_matches('/').to_owned();
    let report = run_write(&state, move |store, index, _config| {
        trash_folder(store, index, &path)
    })
    .await?;
    Ok(Json(report))
}
