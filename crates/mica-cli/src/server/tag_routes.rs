//! HTTP routes for vault-wide tag operations.

use std::sync::Arc;

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path as AxumPath, Query, State};
use mica_core::{
    MicaError, TagOpPlan, TagOpReport, VaultConfig, VaultIndex, VaultStore, delete_tag, merge_tags,
    plan_delete_tag, plan_merge_tags, plan_rename_tag, rename_tag,
};
use serde::{Deserialize, Serialize};

use super::write_routes::parse_json;
use super::{ApiError, AppState, run_write};

/// Request body for `POST /api/tags/rename`.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RenameTagRequest {
    pub(super) from: String,
    pub(super) to: String,
    #[serde(default)]
    pub(super) dry_run: bool,
}

/// Request body for `POST /api/tags/merge`.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct MergeTagsRequest {
    pub(super) sources: Vec<String>,
    pub(super) target: String,
    #[serde(default)]
    pub(super) dry_run: bool,
}

/// Query parameters for `DELETE /api/tags/{*tag}`.
#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct DeleteTagQuery {
    #[serde(default)]
    pub(super) dry_run: bool,
}

/// JSON response for tag operations: a plan on `dry_run`, otherwise a report.
#[derive(Debug, Serialize)]
#[serde(untagged)]
pub(super) enum TagOpResponse {
    Plan(TagOpPlan),
    Report(TagOpReport),
}

async fn run_tag_op<P, E>(
    state: Arc<AppState>,
    dry_run: bool,
    plan: P,
    execute: E,
) -> Result<Json<TagOpResponse>, ApiError>
where
    P: FnOnce(&VaultIndex, &VaultStore) -> Result<TagOpPlan, MicaError> + Send + 'static,
    E: FnOnce(&VaultStore, &mut VaultIndex, &VaultConfig) -> Result<TagOpReport, MicaError>
        + Send
        + 'static,
{
    let response = run_write(&state, move |store, index, config| {
        if dry_run {
            index.sync(store)?;
            return Ok(TagOpResponse::Plan(plan(index, store)?));
        }
        Ok(TagOpResponse::Report(execute(store, index, config)?))
    })
    .await?;
    Ok(Json(response))
}

/// `POST /api/tags/rename`: plan (`dry_run: true`) or execute a tag rename.
pub(super) async fn api_rename_tag(
    State(state): State<Arc<AppState>>,
    payload: Result<Json<RenameTagRequest>, JsonRejection>,
) -> Result<Json<TagOpResponse>, ApiError> {
    let request = parse_json(payload)?;
    let from = request.from;
    let to = request.to;
    let plan_from = from.clone();
    let plan_to = to.clone();
    run_tag_op(
        state,
        request.dry_run,
        move |index, store| plan_rename_tag(index, store, &plan_from, &plan_to),
        move |store, index, config| rename_tag(store, index, config, &from, &to),
    )
    .await
}

/// `POST /api/tags/merge`: plan (`dry_run: true`) or execute a tag merge.
pub(super) async fn api_merge_tags(
    State(state): State<Arc<AppState>>,
    payload: Result<Json<MergeTagsRequest>, JsonRejection>,
) -> Result<Json<TagOpResponse>, ApiError> {
    let request = parse_json(payload)?;
    let sources = request.sources;
    let target = request.target;
    let plan_sources = sources.clone();
    let plan_target = target.clone();
    run_tag_op(
        state,
        request.dry_run,
        move |index, store| plan_merge_tags(index, store, &plan_sources, &plan_target),
        move |store, index, config| merge_tags(store, index, config, &sources, &target),
    )
    .await
}

/// `DELETE /api/tags/{*tag}`: plan (`dry_run=true`) or execute a tag deletion.
pub(super) async fn api_delete_tag(
    State(state): State<Arc<AppState>>,
    AxumPath(raw_tag): AxumPath<String>,
    Query(query): Query<DeleteTagQuery>,
) -> Result<Json<TagOpResponse>, ApiError> {
    let tag = raw_tag.trim_start_matches('/').to_owned();
    let plan_tag = tag.clone();
    run_tag_op(
        state,
        query.dry_run,
        move |index, store| plan_delete_tag(index, store, &plan_tag),
        move |store, index, config| delete_tag(store, index, config, &tag),
    )
    .await
}
