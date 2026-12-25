//! `mica config`: read or patch vault configuration with source metadata.

use std::path::{Path, PathBuf};

use clap::{Args, Subcommand};
use mica_core::{
    AttachmentsConfigPatch, ConfigOverrides, HistoryConfigPatch, InboxConfigPatch,
    NamingConfigPatch, SearchConfigPatch, TemplatesConfigPatch, TokenizerKind, VaultConfigPatch,
    apply_config_patch, resolve_vault_config_from_env,
};

use crate::commands::{CommandError, dir_or_current, fail_core, print_json, to_json};

/// Arguments for `mica config`.
#[derive(Debug, Args)]
pub struct ConfigArgs {
    #[command(subcommand)]
    pub command: ConfigCommand,
}

/// Config subcommands.
#[derive(Debug, Subcommand)]
pub enum ConfigCommand {
    /// Show effective configuration and its source.
    Get(ConfigGetArgs),
    /// Patch one or more configuration keys (KEY=VALUE or KEY VALUE).
    Set(ConfigSetArgs),
}

/// Arguments for `mica config get`.
#[derive(Debug, Args)]
pub struct ConfigGetArgs {
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit the resolved configuration as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Arguments for `mica config set`.
#[derive(Debug, Args)]
pub struct ConfigSetArgs {
    /// Key assignments and optional trailing vault directory.
    #[arg(value_name = "KEY=VALUE")]
    pub args: Vec<String>,
    /// Emit the resolved configuration as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Entry point for `mica config`.
pub fn run(args: ConfigArgs) -> Result<(), CommandError> {
    match args.command {
        ConfigCommand::Get(args) => run_get(args),
        ConfigCommand::Set(args) => run_set(args),
    }
}

fn run_get(args: ConfigGetArgs) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir);
    let (_, resolved) = fail_core(resolve_vault_config_from_env(
        &dir,
        &ConfigOverrides::default(),
    ))?;
    if args.json {
        print_json(&to_json(&resolved)?);
    } else {
        print_resolved(&resolved);
    }
    Ok(())
}

fn run_set(args: ConfigSetArgs) -> Result<(), CommandError> {
    let (tokens, dir) = split_trailing_dir(args.args);
    let patch = parse_patch(&tokens)?;
    let dir = dir_or_current(dir);
    let (_, resolved) = fail_core(apply_config_patch(
        &dir,
        &ConfigOverrides::default(),
        |key| std::env::var(key).ok(),
        &patch,
    ))?;
    if args.json {
        print_json(&to_json(&resolved)?);
    } else {
        print_resolved(&resolved);
    }
    Ok(())
}

pub(crate) fn split_trailing_dir(mut args: Vec<String>) -> (Vec<String>, Option<PathBuf>) {
    if args.len() >= 2 {
        let last = args.last().cloned().unwrap_or_default();
        if !last.contains('=') && Path::new(&last).is_dir() {
            args.pop();
            return (args, Some(PathBuf::from(last)));
        }
    }
    (args, None)
}

fn parse_bool(key: &str, raw: &str) -> Result<bool, CommandError> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "true" | "1" | "yes" | "on" => Ok(true),
        "false" | "0" | "no" | "off" => Ok(false),
        other => Err(CommandError::usage(format!(
            "invalid boolean for {key}: {other}"
        ))),
    }
}

pub(crate) fn parse_patch(tokens: &[String]) -> Result<VaultConfigPatch, CommandError> {
    if tokens.is_empty() {
        return Err(CommandError::usage(
            "config set requires at least one KEY=VALUE assignment",
        ));
    }
    let mut patch = VaultConfigPatch::default();
    let mut index = 0usize;
    while index < tokens.len() {
        let token = &tokens[index];
        let (key, value) = if let Some((key, value)) = token.split_once('=') {
            index += 1;
            (key.to_owned(), value.to_owned())
        } else {
            let Some(value) = tokens.get(index + 1) else {
                return Err(CommandError::usage(format!(
                    "missing value for config key `{token}`"
                )));
            };
            index += 2;
            (token.clone(), value.clone())
        };
        apply_assignment(&mut patch, key.trim(), value.trim())?;
    }
    Ok(patch)
}

fn apply_assignment(
    patch: &mut VaultConfigPatch,
    key: &str,
    value: &str,
) -> Result<(), CommandError> {
    match key {
        "timezone" => patch.timezone = Some(value.to_owned()),
        "locale" => patch.locale = Some(value.to_owned()),
        "frontmatter_format" => patch.frontmatter_format = Some(value.to_owned()),
        "ignore" => {
            patch.ignore = Some(
                value
                    .split(',')
                    .map(str::trim)
                    .filter(|item| !item.is_empty())
                    .map(str::to_owned)
                    .collect(),
            );
        }
        "search.tokenizer" => {
            let tokenizer = TokenizerKind::parse(value)
                .ok_or_else(|| CommandError::usage(format!("invalid search.tokenizer: {value}")))?;
            patch
                .search
                .get_or_insert_with(SearchConfigPatch::default)
                .tokenizer = Some(tokenizer);
        }
        "search.aliases" => {
            patch
                .search
                .get_or_insert_with(SearchConfigPatch::default)
                .aliases = Some(parse_bool(key, value)?);
        }
        "search.tags" => {
            patch
                .search
                .get_or_insert_with(SearchConfigPatch::default)
                .tags = Some(parse_bool(key, value)?);
        }
        "search.attachments" => {
            patch
                .search
                .get_or_insert_with(SearchConfigPatch::default)
                .attachments = Some(parse_bool(key, value)?);
        }
        "naming.template" => {
            patch
                .naming
                .get_or_insert_with(NamingConfigPatch::default)
                .template = Some(value.to_owned());
        }
        "attachments.directory" | "attachments.dir" => {
            patch
                .attachments
                .get_or_insert_with(AttachmentsConfigPatch::default)
                .directory = Some(value.to_owned());
        }
        "inbox.directory" => {
            patch
                .inbox
                .get_or_insert_with(InboxConfigPatch::default)
                .directory = Some(value.to_owned());
        }
        "attachments.paste_image" => {
            patch
                .attachments
                .get_or_insert_with(AttachmentsConfigPatch::default)
                .paste_image = Some(parse_bool(key, value)?);
        }
        "templates.directory" | "templates.dir" => {
            // Fixed at `.mica/templates`; core rejects any other value.
            patch
                .templates
                .get_or_insert_with(TemplatesConfigPatch::default)
                .directory = Some(value.to_owned());
        }
        "history.remote" => {
            patch
                .history
                .get_or_insert_with(HistoryConfigPatch::default)
                .remote = Some(value.to_owned());
        }
        "history.auto_push" => {
            patch
                .history
                .get_or_insert_with(HistoryConfigPatch::default)
                .auto_push = Some(parse_bool(key, value)?);
        }
        "history.auto_commit" => {
            patch
                .history
                .get_or_insert_with(HistoryConfigPatch::default)
                .auto_commit = Some(parse_bool(key, value)?);
        }
        other => {
            return Err(CommandError::usage(format!("unknown config key: {other}")));
        }
    }
    Ok(())
}

pub(crate) fn print_resolved(config: &mica_core::ResolvedVaultConfig) {
    print_field(
        "timezone",
        &config.timezone.value,
        config.timezone.source,
        config.timezone.env_var.as_deref(),
    );
    print_field(
        "locale",
        &config.locale.value,
        config.locale.source,
        config.locale.env_var.as_deref(),
    );
    print_field(
        "frontmatter_format",
        &config.frontmatter_format.value,
        config.frontmatter_format.source,
        config.frontmatter_format.env_var.as_deref(),
    );
    print_field(
        "ignore",
        &format!("{:?}", config.ignore.value),
        config.ignore.source,
        config.ignore.env_var.as_deref(),
    );
    print_field(
        "search.tokenizer",
        config.search.tokenizer.value.as_str(),
        config.search.tokenizer.source,
        config.search.tokenizer.env_var.as_deref(),
    );
    print_field(
        "search.aliases",
        &config.search.aliases.value.to_string(),
        config.search.aliases.source,
        config.search.aliases.env_var.as_deref(),
    );
    print_field(
        "search.tags",
        &config.search.tags.value.to_string(),
        config.search.tags.source,
        config.search.tags.env_var.as_deref(),
    );
    print_field(
        "naming.template",
        &config.naming.template.value,
        config.naming.template.source,
        config.naming.template.env_var.as_deref(),
    );
    print_field(
        "attachments.directory",
        &config.attachments.directory.value,
        config.attachments.directory.source,
        config.attachments.directory.env_var.as_deref(),
    );
    print_field(
        "inbox.directory",
        &config.inbox.directory.value,
        config.inbox.directory.source,
        config.inbox.directory.env_var.as_deref(),
    );
    print_field(
        "attachments.paste_image",
        &config.attachments.paste_image.value.to_string(),
        config.attachments.paste_image.source,
        config.attachments.paste_image.env_var.as_deref(),
    );
    print_field(
        "templates.directory",
        &config.templates.directory.value,
        config.templates.directory.source,
        config.templates.directory.env_var.as_deref(),
    );
    let remote = config.history.remote.value.clone().unwrap_or_default();
    print_field(
        "history.remote",
        &remote,
        config.history.remote.source,
        config.history.remote.env_var.as_deref(),
    );
    print_field(
        "history.auto_push",
        &config.history.auto_push.value.to_string(),
        config.history.auto_push.source,
        config.history.auto_push.env_var.as_deref(),
    );
}

fn print_field(key: &str, value: &str, source: mica_core::ConfigSource, env_var: Option<&str>) {
    let source = match source {
        mica_core::ConfigSource::Cli => "cli",
        mica_core::ConfigSource::Env => "env",
        mica_core::ConfigSource::File => "file",
        mica_core::ConfigSource::Default => "default",
    };
    match env_var {
        Some(name) => println!("{key} = {value} ({source}: {name})"),
        None => println!("{key} = {value} ({source})"),
    }
}
