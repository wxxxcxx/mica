//! HTTP routes for attachment upload, listing, raw asset serving and protected deletion.

use std::sync::Arc;

use axum::Json;
use axum::body::Bytes;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::{HeaderMap, HeaderName, StatusCode, header};
use axum::response::{IntoResponse, Response};
use mica_core::{
    AttachmentCleanupReport, AttachmentInUseError, AttachmentInfo, AttachmentUploadResponse,
    MicaError, cleanup_orphan_attachments, delete_attachment, list_attachments,
    list_orphan_attachments, read_asset_bytes_near, save_attachment,
};
use serde::Deserialize;

use super::multipart::parse_multipart_files;
use super::{ApiError, AppState, run_read, run_write};

#[derive(Debug, Deserialize)]
pub(super) struct AttachmentListQuery {
    pub orphans: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub(super) struct AttachmentDeleteQuery {
    pub force: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub(super) struct AttachmentCleanupQuery {
    pub confirm: Option<bool>,
}

/// `POST /api/attachments`: store a multipart file upload under `attachments.directory`.
pub(super) async fn api_upload_attachment(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<(StatusCode, Json<AttachmentUploadResponse>), ApiError> {
    let request_content_type = headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    let files = parse_multipart_files(request_content_type, &body)?;
    let response = run_write(&state, move |store, _index, config| {
        let mut reports = Vec::with_capacity(files.len());
        for file in files {
            reports.push(save_attachment(
                store,
                config,
                file.filename.as_deref(),
                file.content_type.as_deref(),
                &file.bytes,
            )?);
        }
        AttachmentUploadResponse::from_reports(reports)
    })
    .await?;
    Ok((StatusCode::CREATED, Json(response)))
}

/// `POST /api/attachments/cleanup-orphans`: delete every orphan attachment.
pub(super) async fn api_cleanup_orphans(
    State(state): State<Arc<AppState>>,
    Query(query): Query<AttachmentCleanupQuery>,
) -> Result<Json<AttachmentCleanupReport>, ApiError> {
    if query.confirm != Some(true) {
        return Err(ApiError::bad_request(
            "cleanup requires two-step confirmation: confirm must be true",
        ));
    }
    let report = run_write(&state, |store, index, config| {
        cleanup_orphan_attachments(store, index, config)
    })
    .await?;
    Ok(Json(report))
}

/// `GET /api/attachments`: list attachments, optionally filtering to orphans.
pub(super) async fn api_list_attachments(
    State(state): State<Arc<AppState>>,
    Query(query): Query<AttachmentListQuery>,
) -> Result<Json<Vec<AttachmentInfo>>, ApiError> {
    let orphans_only = query.orphans.unwrap_or(false);
    let items = run_read(&state, move |store, index, config| {
        if orphans_only {
            list_orphan_attachments(store, index, config)
        } else {
            list_attachments(store, index, config)
        }
    })
    .await?;
    Ok(Json(items))
}

#[derive(Debug, Deserialize)]
pub(super) struct AssetQuery {
    /// Referencing note path; ranks same-name candidates for
    /// bare-filename embeds (`![[pic.png]]`).
    pub from: Option<String>,
}

/// `GET /api/asset/{*path}`: stream raw vault file bytes with a guessed content type.
pub(super) async fn api_get_asset(
    State(state): State<Arc<AppState>>,
    AxumPath(raw_path): AxumPath<String>,
    Query(query): Query<AssetQuery>,
) -> Result<Response, ApiError> {
    let path = raw_path.trim_start_matches('/').to_owned();
    let mime = mime_guess::from_path(&path).first_or_octet_stream();
    let bytes = run_read(&state, move |store, _index, config| {
        read_asset_bytes_near(store, config, &path, query.from.as_deref())
    })
    .await?;
    let headers = [
        (header::CONTENT_TYPE, mime.as_ref().to_owned()),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_owned()),
        (
            HeaderName::from_static("content-security-policy"),
            "default-src 'none'; sandbox".to_owned(),
        ),
    ];
    Ok((headers, bytes).into_response())
}

/// `DELETE /api/attachments/{*path}`: delete an attachment, returning `409` JSON if in use.
pub(super) async fn api_delete_attachment(
    State(state): State<Arc<AppState>>,
    AxumPath(raw_path): AxumPath<String>,
    Query(query): Query<AttachmentDeleteQuery>,
) -> Result<Response, ApiError> {
    let path = raw_path.trim_start_matches('/').to_owned();
    let force = query.force.unwrap_or(false);
    let vault = Arc::clone(&state.vault);
    let result = tokio::task::spawn_blocking(move || {
        vault.with_write(|store, index, config| {
            delete_attachment(store, index, config, &path, force)
        })
    })
    .await
    .map_err(|err| ApiError::internal(format!("vault task failed: {err}")))?;
    match result {
        Ok(report) => Ok((StatusCode::OK, Json(report)).into_response()),
        Err(MicaError::AttachmentInUse {
            path,
            referenced_by,
        }) => {
            let message = format!(
                "attachment {path} is referenced by {} note(s)",
                referenced_by.len()
            );
            let payload = AttachmentInUseError {
                path,
                referenced_by,
                message,
            };
            Ok((StatusCode::CONFLICT, Json(payload)).into_response())
        }
        Err(err) => Err(ApiError::from(err)),
    }
}
