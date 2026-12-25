//! `mica template`: list, show and save note templates.

use std::path::PathBuf;

use clap::{Args, Subcommand};
use mica_core::{
    copy_template, create_template, delete_template, get_template, list_templates_with_diagnostics,
    save_note_as_template, update_template,
};

use crate::commands::{
    CommandError, dir_or_current, fail_core, load_config_and_store,
    load_config_and_store_for_write, open_vault_with_config_for_write, parse_note_id, print_json,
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
    /// Move a template into the vault trash.
    Delete(TemplateDeleteArgs),
    /// Create a new blank or supplied-content template.
    New(TemplateNewArgs),
    /// Replace an existing template's content.
    Edit(TemplateEditArgs),
    /// Duplicate a template under a new name.
    Copy(TemplateCopyArgs),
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

/// Arguments for `mica template delete`.
#[derive(Debug, Args)]
pub struct TemplateDeleteArgs {
    /// Template name (with or without `.md` suffix).
    pub name: String,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit the trash report as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Arguments for `mica template new`.
#[derive(Debug, Args)]
pub struct TemplateNewArgs {
    /// Template name (without `.md`).
    pub name: String,
    /// Initial template content (defaults to `# {{title}}`).
    #[arg(long)]
    pub content: Option<String>,
    /// Optional description stored in template frontmatter.
    #[arg(long)]
    pub description: Option<String>,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit template metadata as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Arguments for `mica template edit`.
#[derive(Debug, Args)]
pub struct TemplateEditArgs {
    /// Template name (with or without `.md`).
    pub name: String,
    /// New template content.
    #[arg(long)]
    pub content: Option<String>,
    /// Read new template content from a local file.
    #[arg(long)]
    pub from_file: Option<PathBuf>,
    /// Optional description stored in template frontmatter.
    #[arg(long)]
    pub description: Option<String>,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit template detail as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Arguments for `mica template copy`.
#[derive(Debug, Args)]
pub struct TemplateCopyArgs {
    /// Existing template name.
    pub from: String,
    /// New template name.
    pub to: String,
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Emit template metadata as JSON.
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
        TemplateCommand::Delete(args) => run_delete(args),
        TemplateCommand::New(args) => run_new(args),
        TemplateCommand::Edit(args) => run_edit(args),
        TemplateCommand::Copy(args) => run_copy(args),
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
    for diagnostic in &detail.diagnostics {
        eprintln!(
            "mica: diagnostic: {}: {}",
            diagnostic.path, diagnostic.message
        );
    }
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
    let (config, store) = load_config_and_store_for_write(&dir)?;
    let info = fail_core(save_note_as_template(&store, &config, &id, &args.name))?;
    if args.json {
        print_json(&to_json(&info)?);
    } else {
        println!("saved template {}", info.name);
    }
    Ok(())
}

fn run_delete(args: TemplateDeleteArgs) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir);
    let (config, store, mut index) = open_vault_with_config_for_write(&dir)?;
    let report = fail_core(delete_template(&store, &mut index, &config, &args.name))?;
    if args.json {
        print_json(&to_json(&report)?);
    } else {
        println!(
            "deleted template {} (trash id {})",
            args.name, report.entry.id
        );
    }
    Ok(())
}

fn run_new(args: TemplateNewArgs) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir);
    let (config, store) = load_config_and_store_for_write(&dir)?;
    let info = fail_core(create_template(
        &store,
        &config,
        &args.name,
        args.content.as_deref(),
        args.description.as_deref(),
    ))?;
    if args.json {
        print_json(&to_json(&info)?);
    } else {
        println!("created template {}", info.name);
    }
    Ok(())
}

fn run_edit(args: TemplateEditArgs) -> Result<(), CommandError> {
    if args.content.is_some() && args.from_file.is_some() {
        return Err(CommandError::failure(
            "use either --content or --from-file, not both",
        ));
    }
    let dir = dir_or_current(args.dir);
    let (config, store) = load_config_and_store_for_write(&dir)?;
    let content = if let Some(text) = args.content {
        text
    } else if let Some(path) = args.from_file {
        std::fs::read_to_string(&path).map_err(|err| {
            CommandError::failure(format!("cannot read {}: {err}", path.display()))
        })?
    } else {
        fail_core(get_template(&store, &config, &args.name))?.content
    };
    let detail = fail_core(update_template(
        &store,
        &config,
        &args.name,
        &content,
        args.description.as_deref(),
    ))?;
    if args.json {
        print_json(&to_json(&detail)?);
    } else {
        println!("updated template {}", detail.info.name);
    }
    Ok(())
}

fn run_copy(args: TemplateCopyArgs) -> Result<(), CommandError> {
    let dir = dir_or_current(args.dir);
    let (config, store) = load_config_and_store_for_write(&dir)?;
    let info = fail_core(copy_template(&store, &config, &args.from, &args.to))?;
    if args.json {
        print_json(&to_json(&info)?);
    } else {
        println!("copied template {} -> {}", args.from, info.name);
    }
    Ok(())
}
