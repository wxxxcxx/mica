//! Host and Origin validation middleware preventing DNS rebinding and cross-site writes.

use std::collections::HashSet;
use std::net::{IpAddr, Ipv6Addr};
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
        for normalized in normalize_entries(extra) {
            hosts.insert(normalized);
        }
        Self { hosts }
    }

    /// Read extra hosts from `MICA_ALLOWED_HOSTS` and an optional CLI flag value.
    pub(crate) fn from_sources(bind_host: &str, cli_extra: Option<&str>) -> Self {
        Self::new(bind_host, &source_entries(cli_extra))
    }

    pub(crate) fn is_allowed(&self, raw_host: &str) -> bool {
        normalize_host(raw_host).is_some_and(|host| self.hosts.contains(&host))
    }
}

fn source_entries(cli_extra: Option<&str>) -> Vec<String> {
    let mut extra = Vec::new();
    if let Ok(env_hosts) = std::env::var("MICA_ALLOWED_HOSTS") {
        extra.push(env_hosts);
    }
    if let Some(value) = cli_extra {
        extra.push(value.to_owned());
    }
    extra
}

fn normalize_entries(extra: &[String]) -> Vec<String> {
    extra
        .iter()
        .flat_map(|entry| entry.split(','))
        .filter_map(normalize_host)
        .collect()
}

/// Normalized hosts explicitly configured through `MICA_ALLOWED_HOSTS` or `--allowed-hosts`.
pub(crate) fn explicit_hosts_from_sources(cli_extra: Option<&str>) -> Vec<String> {
    normalize_entries(&source_entries(cli_extra))
}

/// Whether a normalized host refers to loopback only (localhost or 127.0.0.0/8 / ::1).
pub(crate) fn is_loopback_host(raw_host: &str) -> bool {
    let Some(host) = normalize_host(raw_host) else {
        return false;
    };
    if host == "localhost" {
        return true;
    }
    match host.parse::<IpAddr>() {
        Ok(IpAddr::V4(ip)) => ip.is_loopback(),
        Ok(IpAddr::V6(ip)) => {
            ip.is_loopback() || ip.to_ipv4_mapped().is_some_and(|v4| v4.is_loopback())
        }
        Err(_) => false,
    }
}

/// Read the `MICA_TRUST_PROXY` startup switch; only explicit truthy values enable it.
pub(crate) fn trust_proxy_from_env() -> bool {
    trust_proxy_with_env(|key| std::env::var(key).ok())
}

fn trust_proxy_with_env(env_lookup: impl Fn(&str) -> Option<String>) -> bool {
    env_lookup("MICA_TRUST_PROXY").is_some_and(|raw| parse_env_truthy(&raw))
}

fn parse_env_truthy(raw: &str) -> bool {
    matches!(raw.trim().to_ascii_lowercase().as_str(), "true" | "1")
}

fn has_forwarded_headers(headers: &HeaderMap) -> bool {
    ["x-forwarded-for", "x-forwarded-proto", "forwarded"]
        .iter()
        .any(|name| headers.contains_key(*name))
}

/// Refuse proxied requests while auth is disabled unless `MICA_TRUST_PROXY` is enabled.
pub(crate) async fn reject_untrusted_proxy(
    State(state): State<Arc<AppState>>,
    request: Request,
    next: Next,
) -> Response {
    if !state.auth.config.is_enabled()
        && !state.trust_proxy
        && has_forwarded_headers(request.headers())
    {
        // Static assets are covered too: without credentials a proxied client should not get
        // the panel or any API data; pure loopback direct access (no forwarding headers) is
        // unaffected.
        return (
            StatusCode::FORBIDDEN,
            "refusing unauthenticated request via reverse proxy; set MICA_API_TOKEN or \
             MICA_USERNAME + MICA_PASSWORD, or set MICA_TRUST_PROXY=1 only when the proxy \
             handles authentication",
        )
            .into_response();
    }
    next.run(request).await
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Authority {
    host: String,
    port: Option<u16>,
}

/// Parse a Host header or authority value into a lowercase host and optional port.
fn parse_authority(raw: &str) -> Option<Authority> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains(char::is_whitespace) {
        return None;
    }
    if let Some(rest) = trimmed.strip_prefix('[') {
        let (host, after) = rest.split_once(']')?;
        if host.is_empty() {
            return None;
        }
        let port = if after.is_empty() {
            None
        } else {
            let port = after.strip_prefix(':')?;
            Some(parse_port(port)?)
        };
        return Some(Authority {
            host: host.to_ascii_lowercase(),
            port,
        });
    }
    if let Ok(ip) = trimmed.parse::<Ipv6Addr>() {
        return Some(Authority {
            host: ip.to_string(),
            port: None,
        });
    }
    let (host, port) = match trimmed.split_once(':') {
        Some((host, port)) => {
            if host.contains(':') {
                return None;
            }
            (host, Some(parse_port(port)?))
        }
        None => (trimmed, None),
    };
    if host.is_empty() {
        return None;
    }
    Some(Authority {
        host: host.to_ascii_lowercase(),
        port,
    })
}

fn parse_port(raw: &str) -> Option<u16> {
    if raw.is_empty() || !raw.chars().all(|ch| ch.is_ascii_digit()) {
        return None;
    }
    raw.parse::<u16>().ok()
}

/// Normalize a Host header or host entry to a lowercase host without port or brackets.
fn normalize_host(raw: &str) -> Option<String> {
    parse_authority(raw).map(|authority| authority.host)
}

fn is_write_method(method: &Method) -> bool {
    matches!(
        *method,
        Method::POST | Method::PUT | Method::PATCH | Method::DELETE
    )
}

fn parse_origin(value: &str) -> Option<(String, Authority)> {
    let trimmed = value.trim();
    if trimmed.eq_ignore_ascii_case("null") {
        return None;
    }
    let (scheme, rest) = trimmed.split_once("://")?;
    let scheme = scheme.to_ascii_lowercase();
    if scheme != "http" && scheme != "https" {
        return None;
    }
    let authority = rest.split(['/', '?', '#']).next()?;
    Some((scheme, parse_authority(authority)?))
}

#[cfg(test)]
fn origin_host(value: &str) -> Option<String> {
    parse_origin(value).map(|(_, authority)| authority.host)
}

fn request_scheme(headers: &HeaderMap) -> &'static str {
    let https = headers
        .get("x-forwarded-proto")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(',').next())
        .is_some_and(|proto| proto.trim().eq_ignore_ascii_case("https"));
    if https { "https" } else { "http" }
}

fn default_port(scheme: &str) -> u16 {
    if scheme == "https" { 443 } else { 80 }
}

/// Reject requests whose Host or write-request Origin is not allowlisted or not same-origin.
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
    let Ok(origin_value) = origin.to_str() else {
        return false;
    };
    let Some((scheme, origin_authority)) = parse_origin(origin_value) else {
        return false;
    };
    let Some(host_authority) = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .and_then(parse_authority)
    else {
        return false;
    };
    let expected_scheme = request_scheme(headers);
    if scheme != expected_scheme
        || !origin_authority
            .host
            .eq_ignore_ascii_case(&host_authority.host)
        || !allowed.is_allowed(&origin_authority.host)
    {
        return false;
    }
    let origin_port = origin_authority
        .port
        .unwrap_or_else(|| default_port(&scheme));
    let host_port = host_authority
        .port
        .unwrap_or_else(|| default_port(expected_scheme));
    origin_port == host_port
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
        assert_eq!(
            parse_origin("http://127.0.0.1:7717").map(|(_, a)| a),
            Some(Authority {
                host: "127.0.0.1".to_owned(),
                port: Some(7717)
            })
        );
        assert_eq!(parse_origin("ftp://127.0.0.1:7717"), None);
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

    #[test]
    fn classifies_loopback_hosts_and_explicit_sources() {
        for host in [
            "localhost",
            "LOCALHOST:7717",
            "127.0.0.1",
            "127.1.2.3:8080",
            "[::1]:7717",
        ] {
            assert!(is_loopback_host(host), "{host}");
        }
        for host in [
            "notes.example",
            "192.168.1.5",
            "100.64.0.1",
            "evil.localhost",
            "::",
        ] {
            assert!(!is_loopback_host(host), "{host}");
        }
        assert_eq!(
            normalize_entries(&["localhost,notes.example:8443".to_owned()]),
            vec!["localhost".to_owned(), "notes.example".to_owned()]
        );
    }

    #[test]
    fn trust_proxy_switch_requires_explicit_truthy_value() {
        for value in ["1", "true", " TRUE "] {
            assert!(trust_proxy_with_env(|key| {
                (key == "MICA_TRUST_PROXY").then(|| value.to_owned())
            }));
        }
        for value in ["0", "false", "", "yes", "on"] {
            assert!(!trust_proxy_with_env(|key| {
                (key == "MICA_TRUST_PROXY").then(|| value.to_owned())
            }));
        }
        assert!(!trust_proxy_with_env(|_| None));
    }
}
