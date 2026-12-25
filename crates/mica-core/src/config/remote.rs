//! Remote URL credential handling for `history.remote`.

use crate::error::MicaError;

const REMOTE_CREDENTIAL_ERROR: &str = concat!(
    "history.remote must not embed credentials in URL userinfo or query parameters; ",
    "configure system git credentials (credential helper, SSH key or token for git) instead"
);

const SENSITIVE_QUERY_KEY_FRAGMENTS: &[&str] =
    &["token", "password", "passwd", "secret", "apikey", "api_key"];

struct RemoteUrl<'a> {
    scheme: &'a str,
    userinfo: Option<&'a str>,
    host: &'a str,
    suffix: &'a str,
}

fn is_scheme_char(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'-' | b'.')
}

fn is_ssh_style_scheme(scheme: &str) -> bool {
    matches!(
        scheme.to_ascii_lowercase().as_str(),
        "ssh" | "git" | "git+ssh" | "ssh+git"
    )
}

fn parse_remote_url(remote: &str) -> Option<RemoteUrl<'_>> {
    let (scheme, rest) = remote.split_once("://")?;
    if scheme.is_empty() || !scheme.bytes().all(is_scheme_char) {
        return None;
    }
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..end];
    let suffix = &rest[end..];
    let (userinfo, host) = match authority.rsplit_once('@') {
        Some((userinfo, host)) => (Some(userinfo), host),
        None => (None, authority),
    };
    Some(RemoteUrl {
        scheme,
        userinfo,
        host,
        suffix,
    })
}

struct RelativeRemote<'a> {
    userinfo: Option<&'a str>,
    host: &'a str,
    suffix: &'a str,
}

fn parse_protocol_relative(remote: &str) -> Option<RelativeRemote<'_>> {
    let rest = remote.strip_prefix("//")?;
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..end];
    let suffix = &rest[end..];
    let (userinfo, host) = match authority.rsplit_once('@') {
        Some((userinfo, host)) => (Some(userinfo), host),
        None => (None, authority),
    };
    Some(RelativeRemote {
        userinfo,
        host,
        suffix,
    })
}

fn percent_decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%'
            && index + 2 < bytes.len()
            && let (Some(high), Some(low)) = (
                (bytes[index + 1] as char).to_digit(16),
                (bytes[index + 2] as char).to_digit(16),
            )
        {
            decoded.push((high * 16 + low) as u8);
            index += 3;
            continue;
        }
        decoded.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&decoded).into_owned()
}

fn is_sensitive_query_key(raw_key: &str) -> bool {
    let decoded = percent_decode(raw_key).to_ascii_lowercase();
    let key = decoded.trim_end_matches(['[', ']']).replace('-', "_");
    matches!(key.as_str(), "auth" | "pwd" | "pass")
        || SENSITIVE_QUERY_KEY_FRAGMENTS
            .iter()
            .any(|fragment| key.contains(fragment))
}

fn has_sensitive_params(part: &str) -> bool {
    part.split(['&', ';']).any(|pair| {
        let key = pair.split_once('=').map_or(pair, |(key, _)| key);
        !key.is_empty() && is_sensitive_query_key(key)
    })
}

fn has_sensitive_query_or_fragment(raw: &str) -> bool {
    let (before_fragment, fragment) = match raw.split_once('#') {
        Some((before, fragment)) => (before, Some(fragment)),
        None => (raw, None),
    };
    let query = before_fragment.split_once('?').map(|(_, query)| query);
    query.is_some_and(has_sensitive_params) || fragment.is_some_and(has_sensitive_params)
}

fn mask_param(pair: &str) -> String {
    match pair.split_once('=') {
        Some((key, _)) if is_sensitive_query_key(key) => format!("{key}=***"),
        _ => pair.to_owned(),
    }
}

fn mask_params(part: &str) -> String {
    let mut masked = String::with_capacity(part.len());
    let mut start = 0;
    for (index, character) in part.char_indices() {
        if matches!(character, '&' | ';') {
            masked.push_str(&mask_param(&part[start..index]));
            masked.push(character);
            start = index + character.len_utf8();
        }
    }
    masked.push_str(&mask_param(&part[start..]));
    masked
}

fn mask_query_and_fragment(text: &str) -> String {
    let (before_fragment, fragment) = match text.split_once('#') {
        Some((before, fragment)) => (before, Some(fragment)),
        None => (text, None),
    };
    let (path, query) = match before_fragment.split_once('?') {
        Some((path, query)) => (path, Some(query)),
        None => (before_fragment, None),
    };
    let mut masked = path.to_owned();
    if let Some(query) = query {
        masked.push('?');
        masked.push_str(&mask_params(query));
    }
    if let Some(fragment) = fragment {
        masked.push('#');
        masked.push_str(&mask_params(fragment));
    }
    masked
}

/// Mask credentials embedded in a remote URL for display and error messages.
pub(crate) fn mask_history_remote(remote: &str) -> String {
    let Some(parts) = parse_remote_url(remote) else {
        if let Some(relative) = parse_protocol_relative(remote) {
            let authority = match relative.userinfo {
                Some(_) => format!("***@{}", relative.host),
                None => relative.host.to_owned(),
            };
            let suffix = mask_query_and_fragment(relative.suffix);
            return format!("//{authority}{suffix}");
        }
        return mask_query_and_fragment(remote);
    };
    let authority = match parts.userinfo {
        Some(userinfo) => {
            let masked_userinfo = if is_ssh_style_scheme(parts.scheme) {
                match userinfo.split_once(':') {
                    Some((user, _)) => format!("{user}:***"),
                    None => userinfo.to_owned(),
                }
            } else {
                "***".to_owned()
            };
            format!("{masked_userinfo}@{}", parts.host)
        }
        None => parts.host.to_owned(),
    };
    let suffix = mask_query_and_fragment(parts.suffix);
    format!("{}://{authority}{suffix}", parts.scheme)
}

/// Reject URL credentials and sensitive query/fragment parameters; git should
/// use system credential helpers instead.
pub(crate) fn validate_history_remote_credentials(remote: &str) -> Result<(), MicaError> {
    let trimmed = remote.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    let has_embedded_credentials = if let Some(parts) = parse_remote_url(trimmed) {
        parts.userinfo.is_some_and(|userinfo| {
            !userinfo.is_empty() && (!is_ssh_style_scheme(parts.scheme) || userinfo.contains(':'))
        })
    } else {
        parse_protocol_relative(trimmed)
            .and_then(|relative| relative.userinfo)
            .is_some_and(|userinfo| !userinfo.is_empty())
    };
    if has_embedded_credentials || has_sensitive_query_or_fragment(trimmed) {
        return Err(MicaError::InvalidOperation(
            REMOTE_CREDENTIAL_ERROR.to_owned(),
        ));
    }
    Ok(())
}

fn is_url_boundary(character: char) -> bool {
    character.is_whitespace()
        || matches!(
            character,
            '\'' | '"' | '`' | '<' | '>' | '(' | ')' | '[' | ']' | '{' | '}'
        )
}

/// Mask credentials inside URLs found in free-form text such as git stderr.
pub(crate) fn mask_sensitive_text(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut output = String::with_capacity(text.len());
    let mut cursor = 0;
    while let Some(relative) = text[cursor..].find("://") {
        let separator = cursor + relative;
        let mut start = separator;
        while start > cursor && is_scheme_char(bytes[start - 1]) {
            start -= 1;
        }
        if start == separator {
            output.push_str(&text[cursor..separator + 3]);
            cursor = separator + 3;
            continue;
        }
        let mut end = separator + 3;
        for (offset, character) in text[end..].char_indices() {
            if is_url_boundary(character) {
                break;
            }
            end = separator + 3 + offset + character.len_utf8();
        }
        output.push_str(&text[cursor..start]);
        output.push_str(&mask_history_remote(&text[start..end]));
        cursor = end;
    }
    output.push_str(&text[cursor..]);
    output
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mask_hides_http_userinfo_and_sensitive_params() {
        assert_eq!(
            mask_history_remote("https://user:pass@example.com/r.git"),
            "https://***@example.com/r.git"
        );
        assert_eq!(
            mask_history_remote("https://token@example.com/r.git"),
            "https://***@example.com/r.git"
        );
        assert_eq!(
            mask_history_remote("https://example.com/r.git?token=SECRET&foo=bar"),
            "https://example.com/r.git?token=***&foo=bar"
        );
        assert_eq!(
            mask_history_remote("https://example.com/r.git?access_token=SECRET#auth=XYZ"),
            "https://example.com/r.git?access_token=***#auth=***"
        );
        assert_eq!(
            mask_history_remote("ssh://git@github.com/org/repo.git"),
            "ssh://git@github.com/org/repo.git"
        );
        assert_eq!(
            mask_history_remote("ssh://user:pass@github.com/org/repo.git"),
            "ssh://user:***@github.com/org/repo.git"
        );
        assert_eq!(
            mask_history_remote("git@github.com:org/repo.git"),
            "git@github.com:org/repo.git"
        );
        assert_eq!(
            mask_history_remote("//token@example.com/r.git"),
            "//***@example.com/r.git"
        );
        assert_eq!(
            mask_history_remote("//user:pass@example.com/r.git"),
            "//***@example.com/r.git"
        );
        assert_eq!(
            mask_history_remote("git+ssh://git@github.com/org/repo.git"),
            "git+ssh://git@github.com/org/repo.git"
        );
        assert_eq!(
            mask_history_remote("ssh+git://user:pass@github.com/org/repo.git"),
            "ssh+git://user:***@github.com/org/repo.git"
        );
        for (remote, expected) in [
            (
                "https://example.com/r.git?my_token=SECRET",
                "https://example.com/r.git?my_token=***",
            ),
            (
                "https://example.com/r.git?auth_token=SECRET&foo=bar",
                "https://example.com/r.git?auth_token=***&foo=bar",
            ),
            (
                "https://example.com/r.git?api-key=SECRET",
                "https://example.com/r.git?api-key=***",
            ),
            (
                "https://example.com/r.git?token%5B%5D=SECRET",
                "https://example.com/r.git?token%5B%5D=***",
            ),
            (
                "https://example.com/r.git?foo=bar;token=SECRET;author=me",
                "https://example.com/r.git?foo=bar;token=***;author=me",
            ),
        ] {
            let masked = mask_history_remote(remote);
            assert_eq!(masked, expected);
            assert!(!masked.contains("SECRET"), "{masked}");
        }
        assert_eq!(
            mask_history_remote("https://example.com/r.git?foo=bar&author=me"),
            "https://example.com/r.git?foo=bar&author=me"
        );
        assert_eq!(mask_history_remote("/srv/repo.git"), "/srv/repo.git");
        assert_eq!(mask_history_remote("../repo.git"), "../repo.git");
        assert_eq!(mask_history_remote("origin"), "origin");
    }

    #[test]
    fn validate_rejects_userinfo_and_sensitive_params() {
        for remote in [
            "https://user:pass@example.com/r.git",
            "https://token@example.com/r.git",
            "http://token@example.com/r.git",
            "ftp://user:pass@example.com/r.git",
            "ftp://token@example.com/r.git",
            "ssh://user:pass@example.com/r.git",
            "git://user:pass@example.com/r.git",
            "https://example.com/r.git?token=SECRET",
            "https://example.com/r.git?foo=bar&Access%5FToken=SECRET",
            "https://example.com/r.git#password=SECRET",
            "//token@example.com/r.git",
            "//user:pass@example.com/r.git",
            "git+ssh://user:pass@github.com/org/repo.git",
            "ssh+git://user:pass@github.com/org/repo.git",
            "https://example.com/r.git?my_token=SECRET",
            "https://example.com/r.git?auth_token=SECRET",
            "https://example.com/r.git?api-key=SECRET",
            "https://example.com/r.git?token%5B%5D=SECRET",
            "https://example.com/r.git?foo=bar;token=SECRET",
            "https://example.com/r.git?pass=SECRET",
            "https://example.com/r.git?pwd=SECRET",
        ] {
            let err = validate_history_remote_credentials(remote).unwrap_err();
            let message = err.to_string();
            assert!(message.contains("git credentials"), "{message}");
            assert!(!message.contains("SECRET"), "{message}");
            assert!(!message.contains("example.com"), "{message}");
        }
        for remote in [
            "",
            "origin",
            "https://example.com/r.git",
            "https://example.com/r.git?foo=bar",
            "ssh://git@github.com/org/repo.git",
            "git@github.com:org/repo.git",
            "git+ssh://git@github.com/org/repo.git",
            "ssh+git://git@github.com/org/repo.git",
            "https://example.com/r.git?foo=bar&author=me",
            "https://example.com/r.git?foo=bar;author=me",
            "//example.com/r.git",
            "//server/share/repo.git",
            "/srv/repo.git",
            "../repo.git",
        ] {
            validate_history_remote_credentials(remote).unwrap();
        }
    }

    #[test]
    fn mask_text_sanitizes_urls_in_free_form_errors() {
        let text = concat!(
            "fatal: unable to access 'https://user:pass@example.com/r.git/?token=SECRET': ",
            "failed; see (https://example.com/x?access_token=OTHER&foo=bar)"
        );
        let masked = mask_sensitive_text(text);
        assert!(!masked.contains("pass"), "{masked}");
        assert!(!masked.contains("SECRET"), "{masked}");
        assert!(!masked.contains("OTHER"), "{masked}");
        assert!(
            masked.contains("https://***@example.com/r.git/?token=***"),
            "{masked}"
        );
        assert!(
            masked.contains("https://example.com/x?access_token=***&foo=bar"),
            "{masked}"
        );
    }
}
