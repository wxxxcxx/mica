//! Host and Origin validation middleware preventing DNS rebinding and cross-site writes.

use std::collections::HashSet;
use std::net::Ipv6Addr;
use std::sync::Arc;

use axum::extract::{Request, State};
use axum::http::{HeaderMap, Method, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};

use super::AppState;

/// Hostname allowlist shared by Host and Origin validation.
#[derive(Debug, Clone)]
pub(crate) struct AllowedHosts {
    hosts: HashSet<String>,
}

impl AllowedHosts {
    /// Build the allowlist from loopback names, the bind address and extra entries.
    pub(crate) fn new(bind_host: &str, extra: &[String]) -> Self {
        let mut hosts = HashSet::new();
        for name in ["127.0.0.1", "localhost", "::1"] {
            hosts.insert(name.to_owned());
        }
        if let Some(normalized) = normalize_host(bind_host) {
            hosts.insert(normalized);
        }
        for entry in extra {
            for part in entry.split(',') {
                if let Some(normalized) = normalize_host(part) {
                    hosts.insert(normalized);
                }
            }
        }
        Self { hosts }
    }

    /// Read extra hosts from `MICA_ALLOWED_HOSTS` and an optional CLI flag value.
    pub(crate) fn from_sources(bind_host: &str, cli_extra: Option<&str>) -> Self {
        let mut extra = Vec::new();
        if let Ok(env_hosts) = std::env::var("MICA_ALLOWED_HOSTS") {
            extra.push(env_hosts);
        }
        if let Some(value) = cli_extra {
            extra.push(value.to_owned());
        }
        Self::new(bind_host, &extra)
    }

    pub(crate) fn is_allowed(&self, raw_host: &str) -> bool {
        normalize_host(raw_host).is_some_and(|host| self.hosts.contains(&host))
    }
}

/// Normalize a Host header or host entry to a lowercase host without port or brackets.
fn normalize_host(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(rest) = trimmed.strip_prefix('[') {
        let (host, after) = rest.split_once(']')?;
        if host.is_empty() {
            return None;
        }
        if !after.is_empty() {
            let port = after.strip_prefix(':')?;
            if port.is_empty() || !port.chars().all(|ch| ch.is_ascii_digit()) {
                return None;
            }
        }
        return Some(host.to_ascii_lowercase());
    }
    if let Ok(ip) = trimmed.parse::<Ipv6Addr>() {
        return Some(ip.to_string());
    }
    let host = match trimmed.split_once(':') {
        Some((host, port)) => {
            if host.contains(':') || port.is_empty() || !port.chars().all(|ch| ch.is_ascii_digit())
            {
                return None;
            }
            host
        }
        None => trimmed,
    };
    if host.is_empty() {
        return None;
    }
    Some(host.to_ascii_lowercase())
}

fn is_write_method(method: &Method) -> bool {
    matches!(
        *method,
        Method::POST | Method::PUT | Method::PATCH | Method::DELETE
    )
}

fn origin_host(value: &str) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.eq_ignore_ascii_case("null") {
        return None;
    }
    let (_, rest) = trimmed.split_once("://")?;
    let authority = rest.split('/').next()?;
    normalize_host(authority)
}

/// Reject requests whose Host or write-request Origin is not allowlisted.
pub(crate) async fn host_origin_guard(
    State(state): State<Arc<AppState>>,
    request: Request,
    next: Next,
) -> Response {
    let allowed = &state.allowed_hosts;
    if !host_header_allowed(request.headers(), allowed) {
        return (StatusCode::FORBIDDEN, "forbidden host").into_response();
    }
    if is_write_method(request.method()) && !origin_allowed(request.headers(), allowed) {
        return (StatusCode::FORBIDDEN, "forbidden origin").into_response();
    }
    next.run(request).await
}

fn host_header_allowed(headers: &HeaderMap, allowed: &AllowedHosts) -> bool {
    headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|host| allowed.is_allowed(host))
}

fn origin_allowed(headers: &HeaderMap, allowed: &AllowedHosts) -> bool {
    let Some(origin) = headers.get(header::ORIGIN) else {
        return true;
    };
    origin
        .to_str()
        .ok()
        .and_then(origin_host)
        .is_some_and(|host| allowed.is_allowed(&host))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_hosts_and_ports() {
        assert_eq!(
            normalize_host("127.0.0.1:7717").as_deref(),
            Some("127.0.0.1")
        );
        assert_eq!(normalize_host("LocalHost").as_deref(), Some("localhost"));
        assert_eq!(normalize_host("[::1]:7717").as_deref(), Some("::1"));
        assert_eq!(normalize_host("[::1]").as_deref(), Some("::1"));
        assert_eq!(normalize_host("::1").as_deref(), Some("::1"));
        assert_eq!(normalize_host("evil.example:bad"), None);
        assert_eq!(
            origin_host("https://evil.example/path").as_deref(),
            Some("evil.example")
        );
        assert_eq!(origin_host("null"), None);
    }

    #[test]
    fn allowlist_accepts_loopback_bind_and_extra_hosts() {
        let allowed = AllowedHosts::new(
            "127.0.0.1",
            &["notes.example,other.example:8443".to_owned()],
        );
        assert!(allowed.is_allowed("127.0.0.1:7717"));
        assert!(allowed.is_allowed("localhost:7717"));
        assert!(allowed.is_allowed("[::1]:7717"));
        assert!(allowed.is_allowed("notes.example"));
        assert!(allowed.is_allowed("other.example:8443"));
        assert!(!allowed.is_allowed("evil.example"));
    }
}
