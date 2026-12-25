//! Startup warnings for legacy credential files and disabled authentication.

use std::path::Path;

use super::{AuthConfig, ServeArgs};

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
            "mica: warning: auth disabled, anyone who can reach this port can read/write the vault"
        );
    }
}
