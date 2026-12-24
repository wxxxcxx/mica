//! `mica init`: interactively or non-interactively write `.mica.toml`.

use std::path::{Path, PathBuf};

use dialoguer::{Input, Select};
use mica_core::{CONFIG_FILE_NAME, FrontmatterFormat, TokenizerKind, VaultConfig};

use crate::commands::{CommandError, fail_core, flag_value};

const TOKENIZER_OPTIONS: [TokenizerKind; 3] = [
    TokenizerKind::CjkBigram,
    TokenizerKind::Trigram,
    TokenizerKind::Unicode61,
];

const FRONTMATTER_OPTIONS: [FrontmatterFormat; 3] = [
    FrontmatterFormat::Yaml,
    FrontmatterFormat::Toml,
    FrontmatterFormat::Json,
];

#[derive(Debug)]
struct InitArgs {
    dir: PathBuf,
    yes: bool,
    force: bool,
    tokenizer: Option<TokenizerKind>,
    frontmatter: Option<FrontmatterFormat>,
    ignore: Vec<String>,
    naming: Option<String>,
}

impl Default for InitArgs {
    fn default() -> Self {
        Self {
            dir: PathBuf::from("."),
            yes: false,
            force: false,
            tokenizer: None,
            frontmatter: None,
            ignore: Vec::new(),
            naming: None,
        }
    }
}

/// Entry point for `mica init`.
pub fn run(args: &[String]) -> Result<(), CommandError> {
    let parsed = parse_args(args)?;
    if !parsed.dir.is_dir() {
        return Err(CommandError::failure(format!(
            "vault directory not found: {}",
            parsed.dir.display()
        )));
    }
    let config_path = parsed.dir.join(CONFIG_FILE_NAME);
    if config_path.exists() && !parsed.force {
        return Err(CommandError::failure(format!(
            "{} already exists; pass --force to overwrite it",
            config_path.display()
        )));
    }
    let config = build_config(&parsed)?;
    let saved = fail_core(config.save(&parsed.dir))?;
    print_saved(&saved);
    Ok(())
}

fn parse_args(args: &[String]) -> Result<InitArgs, CommandError> {
    let mut parsed = InitArgs::default();
    let mut dir: Option<PathBuf> = None;
    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--yes" | "-y" => parsed.yes = true,
            "--force" | "-f" => parsed.force = true,
            "--tokenizer" => {
                let raw = flag_value(&mut iter, "--tokenizer")?;
                parsed.tokenizer = Some(parse_tokenizer(raw)?);
            }
            "--frontmatter" => {
                let raw = flag_value(&mut iter, "--frontmatter")?;
                parsed.frontmatter = Some(parse_frontmatter(raw)?);
            }
            "--ignore" => {
                parsed
                    .ignore
                    .push(flag_value(&mut iter, "--ignore")?.to_owned());
            }
            "--naming" => {
                parsed.naming = Some(flag_value(&mut iter, "--naming")?.to_owned());
            }
            other if other.starts_with('-') => {
                return Err(CommandError::usage(format!("unknown flag: {other}")));
            }
            other => {
                if dir.is_some() {
                    return Err(CommandError::usage(format!("unexpected argument: {other}")));
                }
                dir = Some(PathBuf::from(other));
            }
        }
    }
    if let Some(dir) = dir {
        parsed.dir = dir;
    }
    Ok(parsed)
}

fn parse_tokenizer(raw: &str) -> Result<TokenizerKind, CommandError> {
    match raw {
        "cjk_bigram" => Ok(TokenizerKind::CjkBigram),
        "trigram" => Ok(TokenizerKind::Trigram),
        "unicode61" => Ok(TokenizerKind::Unicode61),
        other => Err(CommandError::usage(format!(
            "invalid --tokenizer value: {other} (expected cjk_bigram, trigram or unicode61)"
        ))),
    }
}

fn parse_frontmatter(raw: &str) -> Result<FrontmatterFormat, CommandError> {
    match raw {
        "yaml" => Ok(FrontmatterFormat::Yaml),
        "toml" => Ok(FrontmatterFormat::Toml),
        "json" => Ok(FrontmatterFormat::Json),
        other => Err(CommandError::usage(format!(
            "invalid --frontmatter value: {other} (expected yaml, toml or json)"
        ))),
    }
}

fn build_config(parsed: &InitArgs) -> Result<VaultConfig, CommandError> {
    let config = config_from_flags(parsed);
    if parsed.yes {
        Ok(config)
    } else {
        prompt_config(config)
    }
}

fn config_from_flags(parsed: &InitArgs) -> VaultConfig {
    let mut config = VaultConfig::default();
    if let Some(tokenizer) = parsed.tokenizer {
        config.search.tokenizer = tokenizer;
    }
    if let Some(frontmatter) = parsed.frontmatter {
        config.frontmatter_format = frontmatter;
    }
    if !parsed.ignore.is_empty() {
        config.ignore = parsed.ignore.clone();
    }
    if let Some(naming) = &parsed.naming {
        config.naming.template = naming.clone();
    }
    config
}

fn prompt_config(mut config: VaultConfig) -> Result<VaultConfig, CommandError> {
    let tokenizer_labels: Vec<&str> = TOKENIZER_OPTIONS.iter().map(|t| t.as_str()).collect();
    let tokenizer_default = TOKENIZER_OPTIONS
        .iter()
        .position(|t| *t == config.search.tokenizer)
        .unwrap_or(0);
    let tokenizer_index = Select::new()
        .with_prompt("Search tokenizer")
        .items(&tokenizer_labels)
        .default(tokenizer_default)
        .interact()
        .map_err(|err| CommandError::failure(format!("prompt failed: {err}")))?;
    config.search.tokenizer = TOKENIZER_OPTIONS
        .get(tokenizer_index)
        .copied()
        .unwrap_or_default();

    let frontmatter_labels = ["yaml", "toml", "json"];
    let frontmatter_default = FRONTMATTER_OPTIONS
        .iter()
        .position(|f| *f == config.frontmatter_format)
        .unwrap_or(0);
    let frontmatter_index = Select::new()
        .with_prompt("Default frontmatter format")
        .items(&frontmatter_labels)
        .default(frontmatter_default)
        .interact()
        .map_err(|err| CommandError::failure(format!("prompt failed: {err}")))?;
    config.frontmatter_format = FRONTMATTER_OPTIONS
        .get(frontmatter_index)
        .copied()
        .unwrap_or(FrontmatterFormat::Yaml);

    let ignore_input = Input::<String>::new()
        .with_prompt("Extra ignore patterns (comma-separated)")
        .with_initial_text(config.ignore.join(","))
        .interact()
        .map_err(|err| CommandError::failure(format!("prompt failed: {err}")))?;
    config.ignore = parse_ignore_list(&ignore_input);

    let naming = Input::<String>::new()
        .with_prompt("New note naming template")
        .with_initial_text(config.naming.template.clone())
        .interact()
        .map_err(|err| CommandError::failure(format!("prompt failed: {err}")))?;
    let naming = naming.trim();
    if !naming.is_empty() {
        config.naming.template = naming.to_owned();
    }
    Ok(config)
}

fn parse_ignore_list(raw: &str) -> Vec<String> {
    raw.split(',')
        .map(str::trim)
        .filter(|entry| !entry.is_empty())
        .map(str::to_owned)
        .collect()
}

#[allow(clippy::print_stdout)] // CLI prints the generated config path and hint on stdout.
fn print_saved(path: &Path) {
    println!("wrote {}", path.display());
    println!("hint: add .mica/ to your .gitignore so the derived index stays untracked");
}
