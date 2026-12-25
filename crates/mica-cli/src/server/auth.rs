//! Single-user authentication for `mica serve`: token, password login and sessions.

use std::collections::HashMap;
use std::fmt;
use std::fs;
use std::io::Write;
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{ConnectInfo, Request, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};

use super::{AppState, ServeArgs};

#[path = "auth_limits.rs"]
mod auth_limits;
use auth_limits::LoginLimiter;

#[path = "auth_startup.rs"]
mod auth_startup;
pub(crate) use auth_startup::{validate_startup, warn_startup};

const SESSION_COOKIE: &str = "mica_session";
const SESSION_COOKIE_CLEAR: &str = "mica_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0";
const SESSION_TTL: Duration = Duration::from_secs(7 * 24 * 60 * 60);
const MAX_SESSIONS: usize = 32;
const LOGIN_MAX_FAILURES: u32 = 5;
const LOGIN_LOCK_DURATION: Duration = Duration::from_secs(5 * 60);

/// Effective serve credentials resolved from CLI flags and environment variables.
#[derive(Clone, Default, PartialEq, Eq)]
pub(crate) struct AuthConfig {
    pub(crate) username: Option<String>,
    pub(crate) nickname: Option<String>,
    pub(crate) password: Option<String>,
    pub(crate) token: Option<String>,
}

impl fmt::Debug for AuthConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AuthConfig")
            .field("username", &self.username)
            .field("nickname", &self.nickname)
            .field("password", &self.password.as_ref().map(|_| "***"))
            .field("token", &self.token.as_ref().map(|_| "***"))
            .finish()
    }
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

/// On-disk session record: only the hash of the session id is stored, so a
/// leaked file does not yield a usable cookie.
#[derive(Serialize, Deserialize)]
struct PersistedSession {
    id_hash: String,
    expires_at: u64,
}

/// Persisted session file (`.mica/sessions.json`). Sessions are bound to a
/// fingerprint of the configured credentials: changing the password or token
/// invalidates every stored session.
#[derive(Serialize, Deserialize)]
struct PersistedSessions {
    version: u32,
    credential_fingerprint: String,
    sessions: Vec<PersistedSession>,
}

struct SessionStore {
    /// Session id hash -> expiry as Unix seconds.
    entries: HashMap<String, u64>,
    ttl: Duration,
    max_sessions: usize,
    persist_path: Option<PathBuf>,
    credential_fingerprint: String,
}

impl SessionStore {
    #[cfg(test)]
    fn new(ttl: Duration, max_sessions: usize) -> Self {
        Self {
            entries: HashMap::new(),
            ttl,
            max_sessions,
            persist_path: None,
            credential_fingerprint: String::new(),
        }
    }

    /// Load persisted sessions so logins survive a server restart. A missing,
    /// unreadable or credential-mismatched file simply starts empty.
    fn load(
        ttl: Duration,
        max_sessions: usize,
        persist_path: Option<PathBuf>,
        credential_fingerprint: String,
    ) -> Self {
        let mut store = Self {
            entries: HashMap::new(),
            ttl,
            max_sessions,
            persist_path,
            credential_fingerprint,
        };
        let Some(path) = store.persist_path.clone() else {
            return store;
        };
        let Ok(raw) = fs::read_to_string(&path) else {
            return store;
        };
        let Ok(persisted) = serde_json::from_str::<PersistedSessions>(&raw) else {
            eprintln!(
                "mica: warning: ignoring unreadable session file {}",
                path.display()
            );
            return store;
        };
        if persisted.credential_fingerprint != store.credential_fingerprint {
            return store;
        }
        let now = now_unix();
        let mut sessions: Vec<PersistedSession> = persisted
            .sessions
            .into_iter()
            .filter(|session| session.expires_at > now)
            .collect();
        sessions.sort_by_key(|session| session.expires_at);
        if sessions.len() > store.max_sessions {
            sessions.drain(..sessions.len() - store.max_sessions);
        }
        store.entries = sessions
            .into_iter()
            .map(|session| (session.id_hash, session.expires_at))
            .collect();
        store
    }

    fn insert(&mut self, id: &str, now: u64) {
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
        self.entries
            .insert(session_id_hash(id), now + self.ttl.as_secs());
        self.save();
    }

    fn is_valid(&mut self, id: &str, now: u64) -> bool {
        let hash = session_id_hash(id);
        match self.entries.get(&hash).copied() {
            Some(expires_at) if expires_at > now => true,
            Some(_) => {
                self.entries.remove(&hash);
                self.save();
                false
            }
            None => false,
        }
    }

    fn remove(&mut self, id: &str) {
        if self.entries.remove(&session_id_hash(id)).is_some() {
            self.save();
        }
    }

    /// Best-effort atomic write (temp file + rename, owner-only permissions).
    /// A failure only means sessions will not survive the next restart.
    fn save(&self) {
        let Some(path) = &self.persist_path else {
            return;
        };
        let persisted = PersistedSessions {
            version: 1,
            credential_fingerprint: self.credential_fingerprint.clone(),
            sessions: self
                .entries
                .iter()
                .map(|(id_hash, expires_at)| PersistedSession {
                    id_hash: id_hash.clone(),
                    expires_at: *expires_at,
                })
                .collect(),
        };
        let result = (|| -> std::io::Result<()> {
            let parent = path.parent().ok_or_else(|| {
                std::io::Error::new(
                    std::io::ErrorKind::InvalidInput,
                    "session path has no parent",
                )
            })?;
            fs::create_dir_all(parent)?;
            let raw = serde_json::to_string(&persisted).map_err(std::io::Error::other)?;
            let temp_path = parent.join(".sessions.json.tmp");
            {
                let mut temp = fs::File::create(&temp_path)?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    temp.set_permissions(fs::Permissions::from_mode(0o600))?;
                }
                temp.write_all(raw.as_bytes())?;
                temp.sync_all()?;
            }
            fs::rename(&temp_path, path)
        })();
        if let Err(err) = result {
            eprintln!(
                "mica: warning: cannot persist sessions to {}: {err}",
                path.display()
            );
        }
    }
}

fn session_id_hash(id: &str) -> String {
    mica_core::hash_hex(id.as_bytes())
}

fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

/// Fingerprint binding persisted sessions to the current credentials.
fn credential_fingerprint(config: &AuthConfig) -> String {
    let material = format!(
        "{}\0{}\0{}",
        config.username.as_deref().unwrap_or_default(),
        config.password.as_deref().unwrap_or_default(),
        config.token.as_deref().unwrap_or_default()
    );
    mica_core::hash_hex(material.as_bytes())
}

/// Shared auth runtime: credentials, sessions and login rate limits.
pub(crate) struct AuthState {
    pub(crate) config: AuthConfig,
    session_ttl: Duration,
    sessions: Mutex<SessionStore>,
    logins: Mutex<LoginLimiter>,
    tokens: Mutex<LoginLimiter>,
}

impl AuthState {
    pub(crate) fn new(config: AuthConfig, vault_root: &Path) -> Self {
        let persist_path = mica_core::internal_file_path(vault_root, ".mica/sessions.json").ok();
        let fingerprint = credential_fingerprint(&config);
        Self {
            session_ttl: SESSION_TTL,
            sessions: Mutex::new(SessionStore::load(
                SESSION_TTL,
                MAX_SESSIONS,
                persist_path,
                fingerprint,
            )),
            logins: Mutex::new(LoginLimiter::new(LOGIN_MAX_FAILURES, LOGIN_LOCK_DURATION)),
            tokens: Mutex::new(LoginLimiter::new(LOGIN_MAX_FAILURES, LOGIN_LOCK_DURATION)),
            config,
        }
    }

    #[cfg(test)]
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
            tokens: Mutex::new(LoginLimiter::new(max_failures, lock_duration)),
        }
    }
}

/// Resolve credentials from environment variables; secret CLI flags are ignored.
pub(crate) fn load_auth_config(args: &ServeArgs) -> AuthConfig {
    load_auth_config_with_env(args, |key| std::env::var(key).ok())
}

fn load_auth_config_with_env(
    args: &ServeArgs,
    env_lookup: impl Fn(&str) -> Option<String>,
) -> AuthConfig {
    AuthConfig {
        username: pick_with_env(
            args.auth_username.as_deref(),
            &["MICA_USERNAME", "MICA_AUTH_USERNAME"],
            &env_lookup,
        ),
        nickname: pick_with_env(
            args.auth_nickname.as_deref(),
            &["MICA_NICKNAME", "MICA_AUTH_NICKNAME"],
            &env_lookup,
        ),
        password: env_pick(&["MICA_PASSWORD", "MICA_AUTH_PASSWORD"], &env_lookup),
        token: env_pick(&["MICA_API_TOKEN"], &env_lookup),
    }
}

fn env_pick(env_names: &[&str], env_lookup: &impl Fn(&str) -> Option<String>) -> Option<String> {
    env_names
        .iter()
        .find_map(|name| env_lookup(name).filter(|value| !value.trim().is_empty()))
}

fn pick_with_env(
    cli: Option<&str>,
    env_names: &[&str],
    env_lookup: &impl Fn(&str) -> Option<String>,
) -> Option<String> {
    cli.map(str::to_owned)
        .filter(|value| !value.trim().is_empty())
        .or_else(|| env_pick(env_names, env_lookup))
}

#[cfg(test)]
fn pick(cli: Option<&str>, env_names: &[&str]) -> Option<String> {
    pick_with_env(cli, env_names, &|name| std::env::var(name).ok())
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
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct LoginRequest {
    username: String,
    password: String,
}

impl fmt::Debug for LoginRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("LoginRequest")
            .field("username", &self.username)
            .field("password", &"***")
            .finish()
    }
}

/// `GET /api/auth/me`: report whether auth is enabled and whether this request is authenticated.
pub(crate) async fn api_me(
    State(state): State<Arc<AppState>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Response {
    let auth_enabled = state.auth.config.is_enabled();
    let outcome = if auth_enabled {
        authenticate(&state.auth, &headers, Some(addr.ip()))
    } else {
        AuthOutcome::Authenticated
    };
    if matches!(outcome, AuthOutcome::RateLimited) {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            "too many invalid token attempts",
        )
            .into_response();
    }
    let authenticated = matches!(outcome, AuthOutcome::Authenticated);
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
    let Ok(mut limiter) = state.auth.logins.lock() else {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            "login limiter unavailable",
        )
            .into_response();
    };
    if limiter.is_locked(ip, now) {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            "too many failed login attempts",
        )
            .into_response();
    }
    if !password_ok || !username_ok {
        limiter.record_failure(ip, now);
        return (StatusCode::UNAUTHORIZED, "invalid credentials").into_response();
    }
    limiter.record_success(ip);
    drop(limiter);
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
        Ok(mut sessions) => sessions.insert(&session_id, now_unix()),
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
    if !state.auth.config.is_enabled() {
        return next.run(request).await;
    }
    let ip = request
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|info| info.0.ip());
    match authenticate(&state.auth, request.headers(), ip) {
        AuthOutcome::Authenticated => next.run(request).await,
        AuthOutcome::Unauthenticated => (StatusCode::UNAUTHORIZED, "unauthorized").into_response(),
        AuthOutcome::RateLimited => (
            StatusCode::TOO_MANY_REQUESTS,
            "too many invalid token attempts",
        )
            .into_response(),
    }
}

fn is_public_api_path(path: &str) -> bool {
    matches!(
        path,
        "/api/auth/me" | "/api/auth/login" | "/api/auth/logout"
    )
}

enum AuthOutcome {
    Authenticated,
    Unauthenticated,
    RateLimited,
}

fn authenticate(auth: &AuthState, headers: &HeaderMap, ip: Option<IpAddr>) -> AuthOutcome {
    let config = &auth.config;
    if let (Some(expected), Some(provided)) = (config.token.as_deref(), bearer_token(headers)) {
        let matched = constant_time_eq(expected.as_bytes(), provided.as_bytes());
        if let Some(ip) = ip {
            let Ok(mut limiter) = auth.tokens.lock() else {
                return AuthOutcome::Unauthenticated;
            };
            let now = Instant::now();
            if limiter.is_locked(ip, now) {
                return AuthOutcome::RateLimited;
            }
            if matched {
                limiter.record_success(ip);
                return AuthOutcome::Authenticated;
            }
            limiter.record_failure(ip, now);
        } else if matched {
            return AuthOutcome::Authenticated;
        }
    }
    let Some(session_id) = cookie_value(headers, SESSION_COOKIE) else {
        return AuthOutcome::Unauthenticated;
    };
    let Ok(mut sessions) = auth.sessions.lock() else {
        return AuthOutcome::Unauthenticated;
    };
    if sessions.is_valid(&session_id, now_unix()) {
        AuthOutcome::Authenticated
    } else {
        AuthOutcome::Unauthenticated
    }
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
