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
    let now = 1_000_000_u64;
    let state = AuthState::with_policy(
        AuthConfig::default(),
        Duration::from_secs(60),
        2,
        5,
        Duration::from_secs(60),
    );
    {
        let mut sessions = state.sessions.lock().unwrap();
        sessions.insert("old", now);
        sessions.insert("newer", now + 1);
        sessions.insert("newest", now + 2);
        assert!(!sessions.is_valid("old", now + 2));
        assert!(sessions.is_valid("newer", now + 3));
        assert!(sessions.is_valid("newest", now + 3));
        assert!(sessions.is_valid("newer", now + 60));
        assert!(!sessions.is_valid("newer", now + 62));
    }
    assert_eq!(state.session_ttl, Duration::from_secs(60));
}

#[test]
fn sessions_survive_restart_via_persisted_file() {
    let dir = tempfile::tempdir().unwrap();
    let config = AuthConfig {
        username: Some("woz".to_owned()),
        password: Some("secret".to_owned()),
        ..AuthConfig::default()
    };
    {
        let state = AuthState::new(config.clone(), dir.path());
        let mut sessions = state.sessions.lock().unwrap();
        sessions.insert("session-id", now_unix());
    }
    // The raw session id must not be recoverable from the file.
    let raw = std::fs::read_to_string(dir.path().join(".mica/sessions.json")).unwrap();
    assert!(!raw.contains("session-id"));
    // A fresh AuthState (server restart) still accepts the session.
    let state = AuthState::new(config, dir.path());
    let mut sessions = state.sessions.lock().unwrap();
    assert!(sessions.is_valid("session-id", now_unix()));
    // Logout persists too.
    sessions.remove("session-id");
    drop(sessions);
    let state = AuthState::new(
        AuthConfig {
            username: Some("woz".to_owned()),
            password: Some("secret".to_owned()),
            ..AuthConfig::default()
        },
        dir.path(),
    );
    assert!(
        !state
            .sessions
            .lock()
            .unwrap()
            .is_valid("session-id", now_unix())
    );
}

#[test]
fn changing_password_invalidates_persisted_sessions() {
    let dir = tempfile::tempdir().unwrap();
    let config = AuthConfig {
        username: Some("woz".to_owned()),
        password: Some("secret".to_owned()),
        ..AuthConfig::default()
    };
    {
        let state = AuthState::new(config, dir.path());
        state
            .sessions
            .lock()
            .unwrap()
            .insert("session-id", now_unix());
    }
    let changed = AuthConfig {
        username: Some("woz".to_owned()),
        password: Some("rotated".to_owned()),
        ..AuthConfig::default()
    };
    let state = AuthState::new(changed, dir.path());
    assert!(
        !state
            .sessions
            .lock()
            .unwrap()
            .is_valid("session-id", now_unix())
    );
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
    assert_eq!(pick(Some("   "), &[]), None);
    assert_eq!(pick(Some("  "), &["MICA_TEST_UNSET_ENV"]), None);
    assert_eq!(
        pick(Some(" cli "), &["MICA_TEST_UNSET_ENV"]),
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

#[test]
fn secret_cli_flags_are_ignored_and_env_is_authoritative() {
    use clap::Parser;

    #[derive(Debug, Parser)]
    struct TestCli {
        #[command(flatten)]
        serve: ServeArgs,
    }

    let cli = TestCli::parse_from([
        "mica",
        "--api-token",
        "flag-token",
        "--auth-password",
        "flag-pass",
        "--auth-username",
        "cli-user",
    ]);
    let without_env = load_auth_config_with_env(&cli.serve, |_| None);
    assert_eq!(without_env.token, None);
    assert_eq!(without_env.password, None);
    assert_eq!(without_env.username.as_deref(), Some("cli-user"));

    let with_env = load_auth_config_with_env(&cli.serve, |key| match key {
        "MICA_API_TOKEN" => Some("env-token".to_owned()),
        "MICA_PASSWORD" => Some("env-pass".to_owned()),
        _ => None,
    });
    assert_eq!(with_env.token.as_deref(), Some("env-token"));
    assert_eq!(with_env.password.as_deref(), Some("env-pass"));
    assert_eq!(with_env.username.as_deref(), Some("cli-user"));
}

#[test]
fn invalid_token_attempts_are_rate_limited_per_ip() {
    let dir = tempfile::tempdir().unwrap();
    let state = AuthState::new(
        AuthConfig {
            token: Some("good-token".to_owned()),
            ..AuthConfig::default()
        },
        dir.path(),
    );
    let ip = IpAddr::V4(Ipv4Addr::LOCALHOST);
    let mut headers = HeaderMap::new();
    headers.insert(
        header::AUTHORIZATION,
        HeaderValue::from_static("Bearer wrong-token"),
    );
    for _ in 0..5 {
        assert!(matches!(
            authenticate(&state, &headers, Some(ip)),
            AuthOutcome::Unauthenticated
        ));
    }
    assert!(matches!(
        authenticate(&state, &headers, Some(ip)),
        AuthOutcome::RateLimited
    ));
    let mut good = HeaderMap::new();
    good.insert(
        header::AUTHORIZATION,
        HeaderValue::from_static("Bearer good-token"),
    );
    assert!(matches!(
        authenticate(&state, &good, Some(ip)),
        AuthOutcome::RateLimited
    ));
}
