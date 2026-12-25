//! Startup warnings for legacy credential files and disabled authentication.

use std::net::IpAddr;
use std::path::Path;

use crate::commands::CommandError;

use super::{AuthConfig, ServeArgs};
use crate::server::guard;

const LEGACY_AUTH_FILE: &str = ".mica/auth.toml";

/// Warn about legacy credential files and insecure disabled-auth startup states.
pub(crate) fn warn_startup(root: &Path, args: &ServeArgs, config: &AuthConfig) {
    if args.api_token.is_some() || args.auth_password.is_some() {
        eprintln!(
            "mica: warning: --api-token/--auth-password are ignored because command-line \
             secrets leak into shell history and process lists; set MICA_API_TOKEN / \
             MICA_PASSWORD (or MICA_AUTH_PASSWORD) in the environment instead"
        );
    }
    let legacy = root.join(LEGACY_AUTH_FILE);
    match mica_core::internal_file_path(root, LEGACY_AUTH_FILE) {
        Ok(path) if path.is_file() => {
            eprintln!(
                "mica: warning: ignoring legacy {}; credentials are read only from CLI flags and \
                 environment variables. Move them to MICA_API_TOKEN / MICA_PASSWORD (or \
                 MICA_AUTH_*) and delete the file.",
                path.display()
            );
        }
        Ok(_) => {}
        Err(err) => {
            eprintln!(
                "mica: warning: refusing to inspect legacy {}: {err}",
                legacy.display()
            );
        }
    }
    if config.password_ignored() {
        eprintln!(
            "mica: warning: password login is disabled because no username is configured \
             (set MICA_USERNAME or MICA_AUTH_USERNAME, or --auth-username)"
        );
    }
    if !config.is_enabled() {
        eprintln!(
            "mica: warning: auth disabled — only safe for direct local access; anyone who can \
             reach this port can read/write the vault; set MICA_API_TOKEN or MICA_USERNAME + \
             MICA_PASSWORD before exposing through a reverse proxy or tunnel"
        );
    }
}

/// Reject startup combinations that expose an unauthenticated vault through a proxy.
pub(crate) fn validate_startup(
    ip: IpAddr,
    config: &AuthConfig,
    explicit_allowed_hosts: &[String],
    trust_proxy: bool,
) -> Result<(), CommandError> {
    if !ip.is_loopback() && config.token.is_none() {
        return Err(CommandError::failure(
            "refusing to bind non-loopback address without API token \
             (set MICA_API_TOKEN in the environment)",
        ));
    }
    if !config.is_enabled()
        && !trust_proxy
        && let Some(host) = explicit_allowed_hosts
            .iter()
            .find(|host| !guard::is_loopback_host(host))
    {
        return Err(CommandError::failure(format!(
            "refusing non-loopback allowed host '{host}' without auth: it suggests proxy or \
             LAN exposure, which would grant full vault access; set MICA_API_TOKEN or \
             MICA_USERNAME + MICA_PASSWORD, or set MICA_TRUST_PROXY=1 only when the proxy \
             authenticates requests"
        )));
    }
    Ok(())
}
