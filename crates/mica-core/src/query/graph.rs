//! Vault graph export for the whole vault or a local BFS neighborhood.

use std::collections::{BTreeMap, BTreeSet, VecDeque};

use serde::{Deserialize, Serialize};

use crate::error::MicaError;
use crate::index::VaultIndex;
use crate::model::{LinkKind, NoteId};

use super::filter::NoteFilter;
use super::links::parse_link_kind;
use super::{NoteSummary, list_notes};

/// Options controlling graph scope and unresolved link inclusion.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct GraphOptions {
    pub center: Option<NoteId>,
    pub depth: Option<usize>,
    pub include_unresolved: bool,
}

/// One node in the exported graph.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GraphNode {
    pub id: String,
    pub title: String,
    pub tags: Vec<String>,
    pub resolved: bool,
}

/// One directed edge in the exported graph.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GraphEdge {
    pub source: String,
    pub target: String,
    pub kind: LinkKind,
    /// One of `"resolved"`, `"broken"` or `"ambiguous"`.
    pub status: String,
}

/// Nodes and edges of an exported vault graph.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VaultGraph {
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
}

/// Export the whole vault graph or the BFS neighborhood around `options.center`.
pub fn export_graph(index: &VaultIndex, options: &GraphOptions) -> Result<VaultGraph, MicaError> {
    let summaries = list_notes(index, &NoteFilter::default())?;
    let indexed: BTreeSet<String> = summaries
        .iter()
        .map(|summary| summary.id.as_str().to_owned())
        .collect();
    let links = load_links(index)?;
    match &options.center {
        None => Ok(export_full(
            &summaries,
            &links,
            &indexed,
            options.include_unresolved,
        )),
        Some(center) => Ok(export_local(
            &summaries,
            &links,
            &indexed,
            center,
            options.depth.unwrap_or(1),
            options.include_unresolved,
        )),
    }
}

struct LinkRecord {
    source_id: String,
    kind: LinkKind,
    raw_target: String,
    status: String,
    target_id: Option<String>,
}

fn load_links(index: &VaultIndex) -> Result<Vec<LinkRecord>, MicaError> {
    let conn = index.connection();
    let mut stmt = conn.prepare(
        "SELECT source_id, kind, raw_target, status, target_id \
         FROM links ORDER BY source_id ASC, ord ASC",
    )?;
    let mut rows = stmt.query([])?;
    let mut links = Vec::new();
    while let Some(row) = rows.next()? {
        let kind: String = row.get(1)?;
        links.push(LinkRecord {
            source_id: row.get(0)?,
            kind: parse_link_kind(&kind),
            raw_target: row.get(2)?,
            status: row.get(3)?,
            target_id: row.get(4)?,
        });
    }
    Ok(links)
}

fn indexed_nodes(summaries: &[NoteSummary]) -> BTreeMap<String, GraphNode> {
    summaries
        .iter()
        .map(|summary| {
            let id = summary.id.as_str().to_owned();
            let node = GraphNode {
                id: id.clone(),
                title: summary.title.clone(),
                tags: summary.tags.clone(),
                resolved: true,
            };
            (id, node)
        })
        .collect()
}

fn add_virtual_node(
    nodes: &mut BTreeMap<String, GraphNode>,
    indexed: &BTreeSet<String>,
    raw_target: &str,
) {
    if indexed.contains(raw_target) {
        return;
    }
    nodes
        .entry(raw_target.to_owned())
        .or_insert_with(|| GraphNode {
            id: raw_target.to_owned(),
            title: raw_target.to_owned(),
            tags: Vec::new(),
            resolved: false,
        });
}

fn export_full(
    summaries: &[NoteSummary],
    links: &[LinkRecord],
    indexed: &BTreeSet<String>,
    include_unresolved: bool,
) -> VaultGraph {
    let mut nodes = indexed_nodes(summaries);
    let mut edges = Vec::new();
    for link in links {
        if link.status == "resolved" {
            let Some(target_id) = &link.target_id else {
                continue;
            };
            if target_id == &link.source_id {
                continue;
            }
            edges.push(GraphEdge {
                source: link.source_id.clone(),
                target: target_id.clone(),
                kind: link.kind,
                status: link.status.clone(),
            });
        } else if include_unresolved {
            add_virtual_node(&mut nodes, indexed, &link.raw_target);
            edges.push(GraphEdge {
                source: link.source_id.clone(),
                target: link.raw_target.clone(),
                kind: link.kind,
                status: link.status.clone(),
            });
        }
    }
    VaultGraph {
        nodes: nodes.into_values().collect(),
        edges,
    }
}

fn export_local(
    summaries: &[NoteSummary],
    links: &[LinkRecord],
    indexed: &BTreeSet<String>,
    center: &NoteId,
    depth: usize,
    include_unresolved: bool,
) -> VaultGraph {
    if !indexed.contains(center.as_str()) {
        return VaultGraph {
            nodes: Vec::new(),
            edges: Vec::new(),
        };
    }
    let visited = neighborhood(links, center.as_str(), depth);
    let mut nodes = indexed_nodes(summaries);
    nodes.retain(|id, _| visited.contains(id));
    let mut edges = Vec::new();
    for link in links {
        if !visited.contains(&link.source_id) {
            continue;
        }
        if link.status == "resolved" {
            let Some(target_id) = &link.target_id else {
                continue;
            };
            if target_id == &link.source_id || !visited.contains(target_id) {
                continue;
            }
            edges.push(GraphEdge {
                source: link.source_id.clone(),
                target: target_id.clone(),
                kind: link.kind,
                status: link.status.clone(),
            });
        } else if include_unresolved {
            add_virtual_node(&mut nodes, indexed, &link.raw_target);
            edges.push(GraphEdge {
                source: link.source_id.clone(),
                target: link.raw_target.clone(),
                kind: link.kind,
                status: link.status.clone(),
            });
        }
    }
    VaultGraph {
        nodes: nodes.into_values().collect(),
        edges,
    }
}

fn neighborhood(links: &[LinkRecord], center: &str, depth: usize) -> BTreeSet<String> {
    let mut adjacency: BTreeMap<&str, BTreeSet<&str>> = BTreeMap::new();
    for link in links {
        if link.status != "resolved" {
            continue;
        }
        let Some(target_id) = link.target_id.as_deref() else {
            continue;
        };
        if target_id == link.source_id {
            continue;
        }
        adjacency
            .entry(link.source_id.as_str())
            .or_default()
            .insert(target_id);
        adjacency
            .entry(target_id)
            .or_default()
            .insert(link.source_id.as_str());
    }
    let mut visited = BTreeSet::new();
    visited.insert(center.to_owned());
    let mut frontier = VecDeque::new();
    frontier.push_back((center.to_owned(), 0usize));
    while let Some((current, dist)) = frontier.pop_front() {
        if dist >= depth {
            continue;
        }
        let Some(neighbors) = adjacency.get(current.as_str()) else {
            continue;
        };
        for neighbor in neighbors {
            let neighbor = (*neighbor).to_owned();
            if visited.insert(neighbor.clone()) {
                frontier.push_back((neighbor, dist + 1));
            }
        }
    }
    visited
}
