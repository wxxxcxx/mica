//! Subcommand implementations for the mica CLI.

pub mod audit;
pub mod index;
pub mod init;

use std::path::{Path, PathBuf};
use std::process::ExitCode;

use mica_core::{MicaError, VaultConfig, VaultIndex, VaultStore};

/// Error raised by a subcommand, mapped to a process exit code.
#[derive(Debug)]
pub enum CommandError {
    /// Invalid command-line usage (exit code 2).
    Usage(String),
    /// Runtime or environment failure (exit code 1).
    Failure(String),
}

impl CommandError {
    /// Build an invalid-usage error.
    pub fn usage(message: impl Into<String>) -> Self {
        Self::Usage(message.into())
    }

    /// Build a runtime failure.
    pub fn failure(message: impl Into<String>) -> Self {
        Self::Failure(message.into())
    }

    /// Exit code associated with this error kind.
    pub fn exit_code(&self) -> ExitCode {
        match self {
            Self::Usage(_) => ExitCode::from(2),
            Self::Failure(_) => ExitCode::FAILURE,
        }
    }

    /// Human-readable error message.
    pub fn message(&self) -> &str {
        match self {
            Self::Usage(message) | Self::Failure(message) => message,
        }
    }
}

/// Report a subcommand outcome to stderr and map it to an exit code.
#[allow(clippy::print_stderr)] // CLI reports subcommand failures on stderr.
pub fn finish(result: Result<(), CommandError>) -> ExitCode {
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("mica: {}", err.message());
            err.exit_code()
        }
    }
}

/// Map a core error into a runtime command failure.
pub fn fail_core<T>(result: Result<T, MicaError>) -> Result<T, CommandError> {
    result.map_err(|err| CommandError::failure(err.to_string()))
}

/// Read the value following a flag, or fail with a usage error.
pub fn flag_value<'a>(
    iter: &mut impl Iterator<Item = &'a String>,
    flag: &str,
) -> Result<&'a str, CommandError> {
    iter.next()
        .map(String::as_str)
        .ok_or_else(|| CommandError::usage(format!("{flag} requires a value")))
}

/// Parse an optional positional vault directory plus one boolean flag.
pub fn parse_dir_and_flag(args: &[String], flag: &str) -> Result<(PathBuf, bool), CommandError> {
    let mut dir: Option<PathBuf> = None;
    let mut enabled = false;
    for arg in args {
        if arg == flag {
            enabled = true;
        } else if arg.starts_with('-') {
            return Err(CommandError::usage(format!("unknown flag: {arg}")));
        } else if dir.is_some() {
            return Err(CommandError::usage(format!("unexpected argument: {arg}")));
        } else {
            dir = Some(PathBuf::from(arg));
        }
    }
    let dir = dir.unwrap_or_else(|| PathBuf::from("."));
    Ok((dir, enabled))
}

/// Load vault config and open the store and index rooted at `dir`.
pub fn open_vault(dir: &Path) -> Result<(VaultStore, VaultIndex), CommandError> {
    let config = fail_core(VaultConfig::load(dir))?;
    let store = fail_core(VaultStore::new(dir, &config))?;
    let index = fail_core(VaultIndex::open(store.root(), config.search.tokenizer))?;
    Ok((store, index))
}
