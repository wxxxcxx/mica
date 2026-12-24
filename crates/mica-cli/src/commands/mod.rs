//! Subcommand implementations for the mica CLI.

pub mod audit;
pub mod index;
pub mod init;

use std::process::ExitCode;

use mica_core::MicaError;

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
