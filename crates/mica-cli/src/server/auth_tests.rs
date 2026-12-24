//! Unit tests for session storage, login rate limiting and auth helpers.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::net::{IpAddr, Ipv4Addr};
use std::time::{Duration, Instant};

use axum::http::{HeaderMap, HeaderValue, header};

use super::*;

#[test]
fn session_ids_use_csprng_and_are_long_and_distinct() {
    let first = new_session_id().unwrap();
    let second = new_session_id().unwrap();
    assert_eq!(first.len(), 64);
    assert_eq!(second.len(), 64);
    assert_ne!(first, second);
    assert!(first.chars().all(|ch| ch.is_ascii_hexdigit()));
}

#[test]
fn sessions_expire_and_evict_oldest() {
    let now = Instant::now();
    let state = AuthState::with_policy(
        AuthConfig::default(),
        Duration::from_secs(60),
        2,
        5,
        Duration::from_secs(60),
    );
    {
        let mut sessions = state.sessions.lock().unwrap();
        sessions.insert("old".to_owned(), now);
        sessions.insert("newer".to_owned(), now + Duration::from_secs(1));
        sessions.insert("newest".to_owned(), now + Duration::from_secs(2));
        assert!(!sessions.is_valid("old", now + Duration::from_secs(2)));
        assert!(sessions.is_valid("newer", now + Duration::from_secs(3)));
        assert!(sessions.is_valid("newest", now + Duration::from_secs(3)));
        assert!(sessions.is_valid("newer", now + Duration::from_secs(60)));
        assert!(!sessions.is_valid("newer", now + Duration::from_secs(62)));
    }
    assert_eq!(state.session_ttl, Duration::from_secs(60));
}

#[test]
fn login_limiter_locks_for_window_then_recovers() {
    let now = Instant::now();
    let ip = IpAddr::V4(Ipv4Addr::LOCALHOST);
    let mut limiter = LoginLimiter::new(5, Duration::from_secs(300));
    for _ in 0..4 {
        limiter.record_failure(ip, now);
        assert!(!limiter.is_locked(ip, now));
    }
    limiter.record_failure(ip, now);
    assert!(limiter.is_locked(ip, now));
    assert!(limiter.is_locked(ip, now + Duration::from_secs(299)));
    assert!(!limiter.is_locked(ip, now + Duration::from_secs(300)));
    limiter.record_failure(ip, now + Duration::from_secs(300));
    assert!(!limiter.is_locked(ip, now + Duration::from_secs(300)));
    limiter.record_success(ip);
    for _ in 0..4 {
        limiter.record_failure(ip, now + Duration::from_secs(301));
    }
    assert!(!limiter.is_locked(ip, now + Duration::from_secs(301)));
}

#[test]
fn blank_credentials_are_treated_as_unset() {
    assert_eq!(pick(Some("   "), None), None);
    assert_eq!(pick(None, Some("\t\n".to_owned())), None);
    assert_eq!(
        pick(Some("  "), Some("envtok".to_owned())),
        Some("envtok".to_owned())
    );
    assert_eq!(
        pick(Some(" cli "), Some("envtok".to_owned())),
        Some(" cli ".to_owned())
    );
}

#[test]
fn password_login_requires_username() {
    let without_username = AuthConfig {
        password: Some("pass".to_owned()),
        ..AuthConfig::default()
    };
    assert!(!without_username.is_enabled());
    assert!(without_username.password_ignored());
    let with_username = AuthConfig {
        username: Some("w".to_owned()),
        password: Some("pass".to_owned()),
        ..AuthConfig::default()
    };
    assert!(with_username.is_enabled());
    assert!(!with_username.password_ignored());
}

#[test]
fn bearer_scheme_is_case_insensitive() {
    let mut headers = HeaderMap::new();
    headers.insert(
        header::AUTHORIZATION,
        HeaderValue::from_static("bEaReR secret-token"),
    );
    assert_eq!(bearer_token(&headers), Some("secret-token"));
    headers.insert(header::AUTHORIZATION, HeaderValue::from_static("Basic abc"));
    assert_eq!(bearer_token(&headers), None);
}

#[test]
fn https_forwarded_proto_detection() {
    let mut headers = HeaderMap::new();
    assert!(!is_https(&headers));
    headers.insert("x-forwarded-proto", HeaderValue::from_static("https"));
    assert!(is_https(&headers));
    headers.insert("x-forwarded-proto", HeaderValue::from_static("HTTPS, http"));
    assert!(is_https(&headers));
}

#[test]
fn auth_config_and_login_request_debug_redact_secrets() {
    let config = AuthConfig {
        username: Some("w".to_owned()),
        nickname: Some("N".to_owned()),
        password: Some("super-password".to_owned()),
        token: Some("super-token".to_owned()),
    };
    let debug = format!("{config:?}");
    assert!(!debug.contains("super-password"), "{debug}");
    assert!(!debug.contains("super-token"), "{debug}");
    assert!(debug.contains("***"), "{debug}");

    let request = LoginRequest {
        username: "w".to_owned(),
        password: "login-secret".to_owned(),
    };
    let debug = format!("{request:?}");
    assert!(!debug.contains("login-secret"), "{debug}");
    assert!(debug.contains("***"), "{debug}");
}
