//! mica: command-line manager for a Mica Markdown knowledge base.

use std::path::Path;
use std::process::ExitCode;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("parse") => {
            let Some(path) = args.get(1) else {
                eprintln!("usage: mica parse <note.md>");
                return ExitCode::from(2);
            };
            match std::fs::read_to_string(path) {
                Ok(src) => {
                    let meta = mica_core::parse_note(&src);
                    println!("title: {}", meta.title);
                    println!("tags: {:?}", meta.tags);
                    println!("dates: {:?}", meta.dates);
                    println!("links: {:?}", meta.links);
                    ExitCode::SUCCESS
                }
                Err(e) => {
                    eprintln!("mica: {path}: {e}");
                    ExitCode::FAILURE
                }
            }
        }
        Some("tags") => {
            let root = args.get(1).map(String::as_str).unwrap_or(".");
            let mut all = std::collections::BTreeSet::new();
            if let Err(e) = walk(Path::new(root), &mut all) {
                eprintln!("mica: {root}: {e}");
                return ExitCode::FAILURE;
            }
            for t in all {
                println!("{t}");
            }
            ExitCode::SUCCESS
        }
        _ => {
            eprintln!("usage: mica <parse <note.md> | tags [dir]>");
            ExitCode::from(2)
        }
    }
}

fn walk(dir: &Path, out: &mut std::collections::BTreeSet<String>) -> std::io::Result<()> {
    for entry in std::fs::read_dir(dir)? {
        let path = entry?.path();
        if path.is_dir() {
            if path.file_name().is_some_and(|n| n == ".git" || n == "target") {
                continue;
            }
            walk(&path, out)?;
        } else if path.extension().is_some_and(|e| e == "md") {
            if let Ok(src) = std::fs::read_to_string(&path) {
                out.extend(mica_core::parse_note(&src).tags);
            }
        }
    }
    Ok(())
}
