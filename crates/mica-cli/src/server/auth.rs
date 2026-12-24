//! Single-user authentication for `mica serve`: token, password login and sessions.

use std::collections::HashSet;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Request, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use mica_core::load_local_auth_toml;
use serde::{Deserialize, Serialize};

use super::{AppState, ServeArgs};
use crate::commands::CommandError;

const SESSION_COOKIE: &str = "mica_session";
const SESSION_COOKIE_CLEAR: &str = "mica_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0";

static SESSION_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Effective serve credentials resolved from CLI flags, env vars and `.mica/auth.toml`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct AuthConfig {
    pub(crate) username: Option<String>,
    pub(crate) nickname: Option<String>,
    pub(crate) password: Option<String>,
    pub(crate) token: Option<String>,
}

impl AuthConfig {
    /// Authentication is active when either a token or a password is configured.
    pub(crate) fn is_enabled(&self) -> bool {
        self.token.is_some() || self.password.is_some()
    }
}

/// Shared auth runtime: credentials plus issued session ids.
pub(crate) struct AuthState {
    pub(crate) config: AuthConfig,
    pub(crate) sessions: Mutex<HashSet<String>>,
}

impl AuthState {
    pub(crate) fn new(config: AuthConfig) -> Self {
        Self {
            config,
            sessions: Mutex::new(HashSet::new()),
        }
    }
}

/// Resolve credentials with precedence CLI > env > `<vault_root>/.mica/auth.toml`.
pub(crate) fn load_auth_config(
    args: &ServeArgs,
    vault_root: &Path,
) -> Result<AuthConfig, CommandError> {
    let file =
        load_local_auth_toml(vault_root).map_err(|err| CommandError::failure(err.to_string()))?;
    Ok(AuthConfig {
        username: pick(
            args.auth_username.as_deref(),
            env_value("MICA_AUTH_USERNAME"),
            file.username,
        ),
        nickname: pick(
            args.auth_nickname.as_deref(),
            env_value("MICA_AUTH_NICKNAME"),
            file.nickname,
        ),
        password: pick(
            args.auth_password.as_deref(),
            env_value("MICA_AUTH_PASSWORD"),
            file.password,
        ),
        token: pick(
            args.api_token.as_deref(),
            env_value("MICA_API_TOKEN"),
            file.token,
        ),
    })
}

/// Pick the first non-empty value in CLI, env, file order without trimming.
fn pick(cli: Option<&str>, env: Option<String>, file: Option<String>) -> Option<String> {
    cli.map(str::to_owned)
        .filter(|value| !value.is_empty())
        .or_else(|| env.filter(|value| !value.is_empty()))
        .or_else(|| file.filter(|value| !value.is_empty()))
}

fn env_value(name: &str) -> Option<String> {
    std::env::var(name).ok()
}

/// Compare equal-length byte slices without early exit so content timing does not leak.
pub(crate) fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (left, right) in a.iter().zip(b.iter()) {
        diff |= left ^ right;
    }
    diff == 0
}

/// Response body describing the current auth state of a request.
#[derive(Debug, Serialize)]
pub(crate) struct AuthMeResponse {
    auth_enabled: bool,
    authenticated: bool,
    username: Option<String>,
    nickname: Option<String>,
}

/// Login payload; unknown fields are rejected to keep the surface explicit.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct LoginRequest {
    username: String,
    password: String,
}

/// `GET /api/auth/me`: report whether auth is enabled and whether this request is authenticated.
pub(crate) async fn api_me(State(state): State<Arc<AppState>>, headers: HeaderMap) -> Response {
    let auth_enabled = state.auth.config.is_enabled();
    let authenticated = !auth_enabled || is_authenticated(&state, &headers);
    Json(AuthMeResponse {
        auth_enabled,
        authenticated,
        username: state.auth.config.username.clone(),
        nickname: state.auth.config.nickname.clone(),
    })
    .into_response()
}

/// `POST /api/auth/login`: exchange username/password for a session cookie.
pub(crate) async fn api_login(
    State(state): State<Arc<AppState>>,
    payload: Result<Json<LoginRequest>, JsonRejection>,
) -> Response {
    let Ok(Json(request)) = payload else {
        return (StatusCode::BAD_REQUEST, "invalid request body").into_response();
    };
    let config = &state.auth.config;
    let Some(expected_password) = config.password.as_deref() else {
        return (StatusCode::BAD_REQUEST, "login is not configured").into_response();
    };
    let password_ok = constant_time_eq(expected_password.as_bytes(), request.password.as_bytes());
    let username_ok = match config.username.as_deref() {
        Some(expected) => constant_time_eq(expected.as_bytes(), request.username.as_bytes()),
        None => true,
    };
    if !password_ok || !username_ok {
        return (StatusCode::UNAUTHORIZED, "invalid credentials").into_response();
    }
    let session_id = new_session_id();
    let Ok(mut sessions) = state.auth.sessions.lock() else {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            "session store unavailable",
        )
            .into_response();
    };
    sessions.insert(session_id.clone());
    drop(sessions);
    let cookie = format!("{SESSION_COOKIE}={session_id}; HttpOnly; SameSite=Lax; Path=/");
    let mut response = Json(AuthMeResponse {
        auth_enabled: true,
        authenticated: true,
        username: config.username.clone(),
        nickname: config.nickname.clone(),
    })
    .into_response();
    attach_set_cookie(&mut response, &cookie);
    response
}

/// `POST /api/auth/logout`: drop the session referenced by the request cookie.
pub(crate) async fn api_logout(State(state): State<Arc<AppState>>, headers: HeaderMap) -> Response {
    if let Some(session_id) = cookie_value(&headers, SESSION_COOKIE)
        && let Ok(mut sessions) = state.auth.sessions.lock()
    {
        sessions.remove(&session_id);
    }
    let mut response = StatusCode::OK.into_response();
    attach_set_cookie(&mut response, SESSION_COOKIE_CLEAR);
    response
}

/// Middleware guarding `/api/*` (except the auth endpoints) while auth is enabled.
pub(crate) async fn require_auth(
    State(state): State<Arc<AppState>>,
    request: Request,
    next: Next,
) -> Response {
    let path = request.uri().path();
    if !path.starts_with("/api/") || is_public_api_path(path) {
        return next.run(request).await;
    }
    if !state.auth.config.is_enabled() || is_authenticated(&state, request.headers()) {
        return next.run(request).await;
    }
    (StatusCode::UNAUTHORIZED, "unauthorized").into_response()
}

fn is_public_api_path(path: &str) -> bool {
    matches!(
        path,
        "/api/auth/me" | "/api/auth/login" | "/api/auth/logout"
    )
}

fn is_authenticated(state: &AppState, headers: &HeaderMap) -> bool {
    let config = &state.auth.config;
    if let Some(expected) = config.token.as_deref()
        && let Some(provided) = bearer_token(headers)
        && constant_time_eq(expected.as_bytes(), provided.as_bytes())
    {
        return true;
    }
    let Some(session_id) = cookie_value(headers, SESSION_COOKIE) else {
        return false;
    };
    let Ok(sessions) = state.auth.sessions.lock() else {
        return false;
    };
    sessions.contains(&session_id)
}

fn bearer_token(headers: &HeaderMap) -> Option<&str> {
    let value = headers.get(header::AUTHORIZATION)?.to_str().ok()?;
    value.strip_prefix("Bearer ")
}

/// Read one cookie value from a `Cookie` header, splitting on `;` and trimming.
fn cookie_value(headers: &HeaderMap, name: &str) -> Option<String> {
    for value in headers.get_all(header::COOKIE) {
        let Ok(raw) = value.to_str() else {
            continue;
        };
        for pair in raw.split(';') {
            let pair = pair.trim();
            let Some((key, cookie)) = pair.split_once('=') else {
                continue;
            };
            if key.trim() == name {
                return Some(cookie.trim().to_owned());
            }
        }
    }
    None
}

fn new_session_id() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_nanos())
        .unwrap_or_default();
    let counter = SESSION_COUNTER.fetch_add(1, Ordering::Relaxed);
    let seed = format!("{nanos}:{counter}");
    mica_core::hash_hex(seed.as_bytes())
}

fn attach_set_cookie(response: &mut Response, cookie: &str) {
    if let Ok(value) = HeaderValue::from_str(cookie) {
        response.headers_mut().insert(header::SET_COOKIE, value);
    }
}
