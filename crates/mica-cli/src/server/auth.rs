//! Single-user authentication for `mica serve`: token, password login and sessions.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{ConnectInfo, Request, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};

use super::{AppState, ServeArgs};

const SESSION_COOKIE: &str = "mica_session";
const SESSION_COOKIE_CLEAR: &str = "mica_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0";
const SESSION_TTL: Duration = Duration::from_secs(7 * 24 * 60 * 60);
const MAX_SESSIONS: usize = 32;
const LOGIN_MAX_FAILURES: u32 = 5;
const LOGIN_LOCK_DURATION: Duration = Duration::from_secs(5 * 60);
const LEGACY_AUTH_FILE: &str = ".mica/auth.toml";

/// Effective serve credentials resolved from CLI flags and environment variables.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct AuthConfig {
    pub(crate) username: Option<String>,
    pub(crate) nickname: Option<String>,
    pub(crate) password: Option<String>,
    pub(crate) token: Option<String>,
}

impl AuthConfig {
    /// Password login requires both a username and a password.
    pub(crate) fn password_login_enabled(&self) -> bool {
        self.password.is_some() && self.username.is_some()
    }

    /// A password without a username is ignored rather than accepting any username.
    pub(crate) fn password_ignored(&self) -> bool {
        self.password.is_some() && self.username.is_none()
    }

    /// Authentication is active when a token or a complete password login is configured.
    pub(crate) fn is_enabled(&self) -> bool {
        self.token.is_some() || self.password_login_enabled()
    }
}

struct SessionStore {
    entries: HashMap<String, Instant>,
    ttl: Duration,
    max_sessions: usize,
}

impl SessionStore {
    fn new(ttl: Duration, max_sessions: usize) -> Self {
        Self {
            entries: HashMap::new(),
            ttl,
            max_sessions,
        }
    }

    fn insert(&mut self, id: String, now: Instant) {
        self.entries.retain(|_, expires_at| *expires_at > now);
        while self.entries.len() >= self.max_sessions {
            let oldest = self
                .entries
                .iter()
                .min_by_key(|(_, expires_at)| **expires_at)
                .map(|(key, _)| key.clone());
            let Some(oldest) = oldest else {
                break;
            };
            self.entries.remove(&oldest);
        }
        self.entries.insert(id, now + self.ttl);
    }

    fn is_valid(&mut self, id: &str, now: Instant) -> bool {
        match self.entries.get(id).copied() {
            Some(expires_at) if expires_at > now => true,
            Some(_) => {
                self.entries.remove(id);
                false
            }
            None => false,
        }
    }

    fn remove(&mut self, id: &str) {
        self.entries.remove(id);
    }
}

struct LoginRecord {
    failures: u32,
    locked_until: Option<Instant>,
}

struct LoginLimiter {
    records: HashMap<IpAddr, LoginRecord>,
    max_failures: u32,
    lock_duration: Duration,
}

impl LoginLimiter {
    fn new(max_failures: u32, lock_duration: Duration) -> Self {
        Self {
            records: HashMap::new(),
            max_failures,
            lock_duration,
        }
    }

    fn is_locked(&mut self, ip: IpAddr, now: Instant) -> bool {
        let Some(record) = self.records.get_mut(&ip) else {
            return false;
        };
        if let Some(until) = record.locked_until {
            if now < until {
                return true;
            }
            record.locked_until = None;
            record.failures = 0;
        }
        false
    }

    fn record_failure(&mut self, ip: IpAddr, now: Instant) {
        let record = self.records.entry(ip).or_insert(LoginRecord {
            failures: 0,
            locked_until: None,
        });
        if record.locked_until.is_some_and(|until| now >= until) {
            record.failures = 0;
            record.locked_until = None;
        }
        record.failures = record.failures.saturating_add(1);
        if record.failures >= self.max_failures {
            record.locked_until = Some(now + self.lock_duration);
        }
    }

    fn record_success(&mut self, ip: IpAddr) {
        self.records.remove(&ip);
    }
}

/// Shared auth runtime: credentials, sessions and login rate limits.
pub(crate) struct AuthState {
    pub(crate) config: AuthConfig,
    session_ttl: Duration,
    sessions: Mutex<SessionStore>,
    logins: Mutex<LoginLimiter>,
}

impl AuthState {
    pub(crate) fn new(config: AuthConfig) -> Self {
        Self::with_policy(
            config,
            SESSION_TTL,
            MAX_SESSIONS,
            LOGIN_MAX_FAILURES,
            LOGIN_LOCK_DURATION,
        )
    }

    fn with_policy(
        config: AuthConfig,
        session_ttl: Duration,
        max_sessions: usize,
        max_failures: u32,
        lock_duration: Duration,
    ) -> Self {
        Self {
            config,
            session_ttl,
            sessions: Mutex::new(SessionStore::new(session_ttl, max_sessions)),
            logins: Mutex::new(LoginLimiter::new(max_failures, lock_duration)),
        }
    }
}

/// Resolve credentials with precedence CLI > environment. Blank values count as unset.
pub(crate) fn load_auth_config(args: &ServeArgs) -> AuthConfig {
    AuthConfig {
        username: pick(
            args.auth_username.as_deref(),
            env_value("MICA_AUTH_USERNAME"),
        ),
        nickname: pick(
            args.auth_nickname.as_deref(),
            env_value("MICA_AUTH_NICKNAME"),
        ),
        password: pick(
            args.auth_password.as_deref(),
            env_value("MICA_AUTH_PASSWORD"),
        ),
        token: pick(args.api_token.as_deref(), env_value("MICA_API_TOKEN")),
    }
}

/// Warn about legacy credential files and insecure disabled-auth startup states.
pub(crate) fn warn_startup(root: &Path, config: &AuthConfig) {
    let legacy = root.join(LEGACY_AUTH_FILE);
    if legacy.is_file() {
        eprintln!(
            "mica: warning: ignoring legacy {}; credentials are read only from CLI flags and \
             environment variables. Move them to MICA_API_TOKEN / MICA_AUTH_* and delete the file.",
            legacy.display()
        );
    }
    if config.password_ignored() {
        eprintln!(
            "mica: warning: password login is disabled because no username is configured \
             (set MICA_AUTH_USERNAME or --auth-username)"
        );
    }
    if !config.is_enabled() {
        eprintln!(
            "mica: warning: auth disabled, anyone who can reach this port can read/write the vault"
        );
    }
}

fn pick(cli: Option<&str>, env: Option<String>) -> Option<String> {
    cli.map(str::to_owned)
        .filter(|value| !value.trim().is_empty())
        .or_else(|| env.filter(|value| !value.trim().is_empty()))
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
    #[serde(skip_serializing_if = "Option::is_none")]
    username: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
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
    let (username, nickname) = if authenticated {
        (
            state.auth.config.username.clone(),
            state.auth.config.nickname.clone(),
        )
    } else {
        (None, None)
    };
    Json(AuthMeResponse {
        auth_enabled,
        authenticated,
        username,
        nickname,
    })
    .into_response()
}

/// `POST /api/auth/login`: exchange username/password for a session cookie.
pub(crate) async fn api_login(
    State(state): State<Arc<AppState>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    payload: Result<Json<LoginRequest>, JsonRejection>,
) -> Response {
    let ip = addr.ip();
    let now = Instant::now();
    match state.auth.logins.lock() {
        Ok(mut limiter) => {
            if limiter.is_locked(ip, now) {
                return (
                    StatusCode::TOO_MANY_REQUESTS,
                    "too many failed login attempts",
                )
                    .into_response();
            }
        }
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                "login limiter unavailable",
            )
                .into_response();
        }
    }
    let Ok(Json(request)) = payload else {
        return (StatusCode::BAD_REQUEST, "invalid request body").into_response();
    };
    let config = &state.auth.config;
    let (Some(expected_username), Some(expected_password)) =
        (config.username.as_deref(), config.password.as_deref())
    else {
        return (StatusCode::BAD_REQUEST, "login is not configured").into_response();
    };
    let password_ok = constant_time_eq(expected_password.as_bytes(), request.password.as_bytes());
    let username_ok = constant_time_eq(expected_username.as_bytes(), request.username.as_bytes());
    if !password_ok || !username_ok {
        if let Ok(mut limiter) = state.auth.logins.lock() {
            limiter.record_failure(ip, now);
        }
        return (StatusCode::UNAUTHORIZED, "invalid credentials").into_response();
    }
    if let Ok(mut limiter) = state.auth.logins.lock() {
        limiter.record_success(ip);
    }
    let session_id = match new_session_id() {
        Ok(id) => id,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                "cannot generate session id",
            )
                .into_response();
        }
    };
    match state.auth.sessions.lock() {
        Ok(mut sessions) => sessions.insert(session_id.clone(), Instant::now()),
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                "session store unavailable",
            )
                .into_response();
        }
    }
    let secure = if is_https(&headers) { "; Secure" } else { "" };
    let cookie = format!(
        "{SESSION_COOKIE}={session_id}; HttpOnly; SameSite=Lax; Path=/; Max-Age={}{secure}",
        state.auth.session_ttl.as_secs()
    );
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
    let Ok(mut sessions) = state.auth.sessions.lock() else {
        return false;
    };
    sessions.is_valid(&session_id, Instant::now())
}

fn bearer_token(headers: &HeaderMap) -> Option<&str> {
    let value = headers.get(header::AUTHORIZATION)?.to_str().ok()?;
    let (scheme, token) = value.trim().split_once(' ')?;
    let token = token.trim();
    if scheme.eq_ignore_ascii_case("bearer") && !token.is_empty() {
        Some(token)
    } else {
        None
    }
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

fn is_https(headers: &HeaderMap) -> bool {
    headers
        .get("x-forwarded-proto")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(',').next())
        .is_some_and(|proto| proto.trim().eq_ignore_ascii_case("https"))
}

fn new_session_id() -> Result<String, getrandom::Error> {
    let mut bytes = [0u8; 32];
    getrandom::getrandom(&mut bytes)?;
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0f) as usize] as char);
    }
    Ok(out)
}

fn attach_set_cookie(response: &mut Response, cookie: &str) {
    if let Ok(value) = HeaderValue::from_str(cookie) {
        response.headers_mut().insert(header::SET_COOKIE, value);
    }
}

#[cfg(test)]
#[path = "auth_tests.rs"]
mod auth_tests;
