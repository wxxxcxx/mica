//! `mica graph`: export the vault graph or a local neighborhood.

use std::path::PathBuf;

use clap::Args;
use mica_core::{GraphOptions, GraphScope, NoteId, VaultGraph, export_graph};

use crate::commands::{
    CommandError, dir_or_current, fail_core, print_json, to_json, with_synced_vault,
};

/// Arguments for `mica graph`.
#[derive(Debug, Args)]
pub struct GraphArgs {
    /// Vault directory (defaults to the current directory).
    pub dir: Option<PathBuf>,
    /// Export the global graph (all notes and tag nodes).
    #[arg(long)]
    pub global: bool,
    /// Restrict the graph to the neighborhood of this note id.
    #[arg(long)]
    pub center: Option<String>,
    /// Maximum hops from the center note (defaults to 1).
    #[arg(long)]
    pub depth: Option<usize>,
    /// Maximum number of nodes to return (defaults to 2000).
    #[arg(long)]
    pub limit: Option<usize>,
    /// Include broken and ambiguous link edges.
    #[arg(long)]
    pub include_unresolved: bool,
    /// Emit the graph as JSON.
    #[arg(long)]
    pub json: bool,
}

/// Entry point for `mica graph`.
pub fn run(args: GraphArgs) -> Result<(), CommandError> {
    let center = match args.center {
        Some(raw) => Some(fail_core(NoteId::new(raw))?),
        None => None,
    };
    let options = GraphOptions {
        center: if args.global { None } else { center },
        depth: args.depth,
        include_unresolved: args.include_unresolved,
        scope: if args.global {
            GraphScope::Global
        } else {
            GraphScope::Local
        },
        limit: args.limit,
    };
    let dir = dir_or_current(args.dir);
    let graph = with_synced_vault(&dir, |_, index| fail_core(export_graph(index, &options)))?;
    if args.json {
        print_json(&to_json(&graph)?);
    } else {
        print_human(&graph);
    }
    Ok(())
}

fn print_human(graph: &VaultGraph) {
    println!("Nodes: {}", graph.nodes.len());
    println!("Edges: {}", graph.edges.len());
    if graph.truncated {
        println!("Truncated: true");
    }
    for edge in &graph.edges {
        println!("{} -> {} [{}]", edge.source, edge.target, edge.status);
    }
}
