//! Shape allowlist for `history.remote` to prevent git option and transport injection.

use crate::error::MicaError;

const REMOTE_SHAPE_ERROR: &str = concat!(
    "history.remote must be a git URL (https, http, ssh, git, git+ssh or ssh+git), ",
    "an scp-like [user@]host:path address, a plain remote name, or a local path; ",
    "option-like values, scheme:: transport helpers, unsupported URL schemes, ",
    "protocol-relative values and whitespace/control characters are not allowed"
);

const ALLOWED_URL_SCHEMES: &[&str] = &["https", "http", "ssh", "git", "git+ssh", "ssh+git"];

fn is_scheme_char(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'-' | b'.')
}

fn is_transport_helper(remote: &str) -> bool {
    let bytes = remote.as_bytes();
    if !bytes.first().is_some_and(u8::is_ascii_alphabetic) {
        return false;
    }
    let mut cursor = 1;
    while cursor < bytes.len() && is_scheme_char(bytes[cursor]) {
        cursor += 1;
    }
    remote[cursor..].starts_with("::")
}

fn is_allowed_url(remote: &str) -> bool {
    let Some((scheme, rest)) = remote.split_once("://") else {
        return false;
    };
    if scheme.is_empty()
        || !scheme.bytes().all(is_scheme_char)
        || !ALLOWED_URL_SCHEMES
            .iter()
            .any(|allowed| scheme.eq_ignore_ascii_case(allowed))
    {
        return false;
    }
    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    let host = authority
        .rsplit_once('@')
        .map_or(authority, |(_, host)| host);
    !host.is_empty() && !host.starts_with('-')
}

fn is_scp_like(remote: &str) -> bool {
    let Some((authority, path)) = remote.split_once(':') else {
        return false;
    };
    if path.is_empty() || authority.is_empty() {
        return false;
    }
    let (user, host) = match authority.rsplit_once('@') {
        Some((user, host)) => (Some(user), host),
        None => (None, authority),
    };
    if user.is_some_and(str::is_empty) {
        return false;
    }
    !host.is_empty() && !host.starts_with('-') && !host.contains('/')
}

fn is_plain_remote_name(remote: &str) -> bool {
    let bytes = remote.as_bytes();
    !bytes.is_empty()
        && bytes[0].is_ascii_alphanumeric()
        && bytes
            .iter()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
        && remote != "."
        && remote != ".."
}

fn is_local_path(remote: &str) -> bool {
    remote.starts_with('/')
        || remote.starts_with("./")
        || remote.starts_with("../")
        || remote.starts_with("~/")
        || (!remote.starts_with('-') && remote.contains('/'))
}

/// Validate that `remote` matches one of the supported git remote forms.
pub(super) fn validate_history_remote_shape(remote: &str) -> Result<(), MicaError> {
    let trimmed = remote.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    if remote
        .chars()
        .any(|ch| ch.is_whitespace() || ch.is_control())
    {
        return Err(MicaError::InvalidOperation(REMOTE_SHAPE_ERROR.to_owned()));
    }
    if trimmed.starts_with('-') || trimmed.starts_with("//") || is_transport_helper(trimmed) {
        return Err(MicaError::InvalidOperation(REMOTE_SHAPE_ERROR.to_owned()));
    }
    if trimmed.contains("://") {
        if is_allowed_url(trimmed) {
            return Ok(());
        }
        return Err(MicaError::InvalidOperation(REMOTE_SHAPE_ERROR.to_owned()));
    }
    if is_scp_like(trimmed) || is_plain_remote_name(trimmed) || is_local_path(trimmed) {
        return Ok(());
    }
    Err(MicaError::InvalidOperation(REMOTE_SHAPE_ERROR.to_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shape_rejects_injection_forms_and_accepts_standard_remotes() {
        for remote in [
            "ext::sh -c echo",
            "fd::",
            "--upload-pack=touch /tmp/x",
            "-oProxyCommand=sh",
            "file:///tmp/x",
            "ftp://example.com/repo.git",
            "//example.com/x",
            "https://example.com/repo with space",
        ] {
            let err = validate_history_remote_shape(remote).unwrap_err();
            let message = err.to_string();
            assert!(message.contains("history.remote"), "{message}");
            assert!(!message.contains(remote), "{message}");
        }
        for remote in [
            "",
            "https://example.com/repo.git",
            "HTTP://example.com/repo.git",
            "ssh://git@github.com/org/repo.git",
            "ssh://git@[::1]/repo.git",
            "git+ssh://git@github.com/org/repo.git",
            "git@github.com:org/repo.git",
            "origin",
            "/srv/repo.git",
            "./repo.git",
            "../repo.git",
            "~/repo.git",
            "relative/repo.git",
        ] {
            validate_history_remote_shape(remote).unwrap();
        }
    }
}
