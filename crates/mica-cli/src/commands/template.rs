//! `mica template`: list, show and save note templates.

use std::path::PathBuf;

use clap::{Args, Subcommand};
use mica_core::{get_template, list_templates_with_diagnostics, save_note_as_template};

use crate::commands::{
    CommandError, dir_or_current, fail_core, load_config_and_store, parse_note_id, print_json,
    to_json,
};

/// Arguments for `mica template`.
#[derive(Debug, Args)]
pub struct TemplateArgs {
    #[command(subcommand)]
    pub command: TemplateCommand,
}

/// Template subcommands.
#[derive(Debug, Subcommand)]
pub enum TemplateCommand {
    /// List available templates sorted by name.
    List(TemplateListArgs),
    /// Show one template including its raw content.
    Show(TemplateShowArgs),
    /// Save an existing note as a template.
    Save(TemplateSaveArgs),
}

/// Arguments for `mica template list`.
#[derive(Debug, Args)]
pub struct TemplateListArgs {
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit template metadata as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Arguments for `mica template show`.
#[derive(Debug, Args)]
pub struct TemplateShowArgs {
    /// Template name without the `.md` suffix.
    pub name: String,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit template metadata and content as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Arguments for `mica template save`.
#[derive(Debug, Args)]
pub struct TemplateSaveArgs {
    /// Note id (vault-relative path ending in `.md`) to save as a template.
    pub note_path: String,
    /// Template name to create (without `.md`).
    #[arg(long)]
    pub name: String,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit the saved template metadata as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Entry point for `mica template`.
pub fn run(args: TemplateArgs) -> Result<(), CommandError> {
    match args.command {
        TemplateCommand::List(args) => run_list(args),
        TemplateCommand::Show(args) => run_show(args),
        TemplateCommand::Save(args) => run_save(args),
    }
}

fn run_list(args: TemplateListArgs) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir);
    let (config, store) = load_config_and_store(&dir)?;
    let (templates, diagnostics) = fail_core(list_templates_with_diagnostics(&store, &config))?;
    for diagnostic in &diagnostics {
        eprintln!(
            "mica: diagnostic: {}: {}",
            diagnostic.path, diagnostic.message
        );
    }
    if args.json {
        print_json(&to_json(&templates)?);
    } else if templates.is_empty() {
        println!("no templates");
    } else {
        for info in &templates {
            println!("{}", info.name);
        }
    }
    Ok(())
}

fn run_show(args: TemplateShowArgs) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir);
    let (config, store) = load_config_and_store(&dir)?;
    let detail = fail_core(get_template(&store, &config, &args.name))?;
    if args.json {
        print_json(&to_json(&detail)?);
    } else {
        print!("{}", detail.content);
        if !detail.content.ends_with('\n') {
            println!();
        }
    }
    Ok(())
}

fn run_save(args: TemplateSaveArgs) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir);
    let id = parse_note_id(&args.note_path)?;
    let (config, store) = load_config_and_store(&dir)?;
    let info = fail_core(save_note_as_template(&store, &config, &id, &args.name))?;
    if args.json {
        print_json(&to_json(&info)?);
    } else {
        println!("saved template {}", info.name);
    }
    Ok(())
}
