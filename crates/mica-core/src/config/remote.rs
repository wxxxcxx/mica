//! Remote URL credential handling for `history.remote`.

use crate::error::MicaError;

fn split_url_userinfo(remote: &str) -> Option<(&str, &str, &str, &str)> {
    let (scheme, rest) = remote.split_once("://")?;
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..end];
    let (userinfo, host) = authority.rsplit_once('@')?;
    Some((scheme, userinfo, host, &rest[end..]))
}

/// Replace a password embedded in URL userinfo with `***` for display.
pub(crate) fn mask_history_remote(remote: &str) -> String {
    let Some((scheme, userinfo, host, suffix)) = split_url_userinfo(remote) else {
        return remote.to_owned();
    };
    let masked_userinfo = match userinfo.split_once(':') {
        Some((user, _)) => format!("{user}:***"),
        None => userinfo.to_owned(),
    };
    format!("{scheme}://{masked_userinfo}@{host}{suffix}")
}

/// Reject URL userinfo passwords; git should use system credential helpers.
pub(crate) fn validate_history_remote_credentials(remote: &str) -> Result<(), MicaError> {
    let trimmed = remote.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    if let Some((_, userinfo, _, _)) = split_url_userinfo(trimmed)
        && userinfo.contains(':')
    {
        return Err(MicaError::InvalidOperation(
            concat!(
                "history.remote must not embed credentials in URL userinfo; configure system git ",
                "credentials (credential helper, SSH key or token for git) instead"
            )
            .to_owned(),
        ));
    }
    Ok(())
}
