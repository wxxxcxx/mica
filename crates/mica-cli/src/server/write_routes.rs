//! HTTP write routes backed by the safe `mica_core::edit` operations.

use std::sync::Arc;

use axum::Json;
use axum::extract::{Path as AxumPath, State};
use axum::http::StatusCode;
use mica_core::{
    CreateNoteOptions, FrontmatterFormat, FrontmatterPatch, MicaError, NoteId, VaultStore,
    append_note_body, create_note, get_note_detail, parse_note, patch_frontmatter, plan_rename,
    rename_note, toggle_note_task,
};

use super::dto::{
    CreateNoteRequest, NoteDetailDto, NoteSummaryDto, PatchNoteRequest, RenameRequest,
};
use super::routes::{ApiError, detail_dto};
use super::{AppState, VaultRuntime};

async fn run_write<T, F>(state: &AppState, f: F) -> Result<T, ApiError>
where
    T: Send + 'static,
    F: FnOnce(&mut VaultRuntime) -> Result<T, ApiError> + Send + 'static,
{
    let vault = Arc::clone(&state.vault);
    tokio::task::spawn_blocking(move || {
        let mut runtime = vault
            .lock()
            .map_err(|_| ApiError::internal("vault lock poisoned"))?;
        f(&mut runtime)
    })
    .await
    .map_err(|err| ApiError::internal(format!("write task failed: {err}")))?
}

fn parse_md_note_id(raw: &str, field: &str) -> Result<NoteId, ApiError> {
    let id = NoteId::new(raw.to_string())
        .map_err(|_| ApiError::bad_request(format!("invalid {field}: {raw}")))?;
    if !id.as_str().to_ascii_lowercase().ends_with(".md") {
        return Err(ApiError::bad_request(format!(
            "{field} must end with .md: {}",
            id.as_str()
        )));
    }
    Ok(id)
}

fn parse_format(raw: &str) -> Result<FrontmatterFormat, ApiError> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "yaml" => Ok(FrontmatterFormat::Yaml),
        "toml" => Ok(FrontmatterFormat::Toml),
        "json" => Ok(FrontmatterFormat::Json),
        "none" => Ok(FrontmatterFormat::None),
        _ => Err(ApiError::bad_request(format!(
            "invalid format: {raw} (expected yaml, toml, json or none)"
        ))),
    }
}

fn patch_is_active(patch: &FrontmatterPatch) -> bool {
    patch.title.is_some()
        || !patch.add_tags.is_empty()
        || !patch.remove_tags.is_empty()
        || !patch.add_aliases.is_empty()
        || !patch.remove_aliases.is_empty()
        || !patch.set_extra.is_empty()
        || !patch.unset_extra.is_empty()
        || patch.updated.is_some()
}

/// `POST /api/notes`: create a note and return its summary with `201 Created`.
pub(super) async fn api_create_note(
    State(state): State<Arc<AppState>>,
    Json(request): Json<CreateNoteRequest>,
) -> Result<(StatusCode, Json<NoteSummaryDto>), ApiError> {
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
    let summary = run_write(&state, move |runtime| {
        let summary = create_note(
            &runtime.store,
            &mut runtime.index,
            &runtime.config,
            &options,
        )?;
        Ok(NoteSummaryDto::from_summary(&runtime.index, &summary))
    })
    .await?;
    Ok((StatusCode::CREATED, Json(summary)))
}

/// `PATCH /api/note/{*path}`: patch frontmatter, toggle a task and/or append body.
pub(super) async fn api_patch_note(
    State(state): State<Arc<AppState>>,
    AxumPath(raw_path): AxumPath<String>,
    Json(request): Json<PatchNoteRequest>,
) -> Result<Json<NoteDetailDto>, ApiError> {
    let id = parse_md_note_id(raw_path.trim_start_matches('/'), "path")?;
    let patch = request.frontmatter.unwrap_or_default();
    let patch_active = patch_is_active(&patch);
    if !patch_active && request.toggle_task.is_none() && request.append.is_none() {
        return Err(ApiError::bad_request(
            "no edits requested; provide frontmatter, toggle_task or append",
        ));
    }
    let task = request.toggle_task;
    let append = request.append;
    let detail = run_write(&state, move |runtime| {
        if let Some(task) = &task {
            validate_task_index(&runtime.store, &id, task.index)?;
        }
        if patch_active {
            patch_frontmatter(
                &runtime.store,
                &mut runtime.index,
                &runtime.config,
                &id,
                &patch,
            )?;
        }
        if let Some(task) = &task {
            toggle_note_task(
                &runtime.store,
                &mut runtime.index,
                &id,
                task.index,
                task.checked,
            )?;
        }
        if let Some(text) = &append {
            append_note_body(&runtime.store, &mut runtime.index, &id, text)?;
        }
        let detail = get_note_detail(&runtime.index, &runtime.store, &id)?
            .ok_or_else(|| MicaError::NoteNotFound(id.clone()))?;
        Ok(detail_dto(detail))
    })
    .await?;
    Ok(Json(detail))
}

fn validate_task_index(store: &VaultStore, id: &NoteId, task_index: usize) -> Result<(), ApiError> {
    let content = match store.read_note(id) {
        Ok((content, _)) => content,
        Err(MicaError::Io { source, .. }) if source.kind() == std::io::ErrorKind::NotFound => {
            return Err(MicaError::NoteNotFound(id.clone()).into());
        }
        Err(err) => return Err(err.into()),
    };
    let parsed = parse_note(id.clone(), &content, None);
    if task_index >= parsed.tasks.len() {
        return Err(MicaError::InvalidOperation(format!(
            "task index {task_index} is out of range"
        ))
        .into());
    }
    Ok(())
}

/// `POST /api/rename`: plan a rename (`dry_run: true`) or execute it.
pub(super) async fn api_rename(
    State(state): State<Arc<AppState>>,
    Json(request): Json<RenameRequest>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let from = parse_md_note_id(&request.from, "from")?;
    let to = parse_md_note_id(&request.to, "to")?;
    let dry_run = request.dry_run;
    let value = run_write(&state, move |runtime| {
        if dry_run {
            runtime.index.sync(&runtime.store)?;
            let plan = plan_rename(&runtime.index, &runtime.store, &from, &to)?;
            return serde_json::to_value(&plan)
                .map_err(|err| ApiError::internal(format!("cannot serialize rename plan: {err}")));
        }
        let report = rename_note(&runtime.store, &mut runtime.index, &from, &to)?;
        serde_json::to_value(&report)
            .map_err(|err| ApiError::internal(format!("cannot serialize rename report: {err}")))
    })
    .await?;
    Ok(Json(value))
}
