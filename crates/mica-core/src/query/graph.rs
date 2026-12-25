//! Vault graph export for the whole vault or a local BFS neighborhood.

use std::collections::{BTreeMap, BTreeSet, VecDeque};

use serde::{Deserialize, Serialize};

use crate::error::MicaError;
use crate::index::VaultIndex;
use crate::model::{LinkKind, NoteId};
use crate::resolve::LinkResolution;

use super::filter::NoteFilter;
use super::{NoteSummary, list_notes};

/// Default maximum number of nodes returned by a graph export.
pub const DEFAULT_GRAPH_NODE_LIMIT: usize = 2000;

/// Scope of a graph export.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum GraphScope {
    #[default]
    Local,
    Global,
}

/// Options controlling graph scope, unresolved links and node limits.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct GraphOptions {
    pub center: Option<NoteId>,
    /// Maximum number of hops for the resolved BFS when `center` is set; defaults to 1.
    pub depth: Option<usize>,
    pub include_unresolved: bool,
    #[serde(default)]
    pub scope: GraphScope,
    #[serde(default)]
    pub limit: Option<usize>,
}

/// One node in the exported graph.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GraphNode {
    pub id: String,
    pub title: String,
    pub tags: Vec<String>,
    pub resolved: bool,
    /// `"note"` or `"tag"`.
    #[serde(default)]
    pub kind: String,
}

/// One directed edge in the exported graph.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GraphEdge {
    pub source: String,
    pub target: String,
    pub kind: LinkKind,
    /// One of `"resolved"`, `"broken"` or `"ambiguous"`.
    pub status: String,
    /// `"link"` for note links or `"tag"` for note-to-tag edges.
    #[serde(default)]
    pub relation: String,
}

/// Nodes and edges of an exported vault graph.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VaultGraph {
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
    /// Whether the graph was truncated to the configured node limit.
    #[serde(default)]
    pub truncated: bool,
}

/// Export the graph according to `options`.
pub fn export_graph(index: &VaultIndex, options: &GraphOptions) -> Result<VaultGraph, MicaError> {
    let source = GraphSource::load(index, options.include_unresolved)?;
    let graph = match options.scope {
        GraphScope::Global => source.export_global(),
        GraphScope::Local => match &options.center {
            None => source.export_full(),
            Some(center) => source.export_local(center, options.depth.unwrap_or(1)),
        },
    };
    let limit = options.limit.unwrap_or(DEFAULT_GRAPH_NODE_LIMIT);
    Ok(truncate_graph(graph, limit))
}

fn truncate_graph(mut graph: VaultGraph, limit: usize) -> VaultGraph {
    if graph.nodes.len() <= limit {
        return graph;
    }
    graph.nodes.sort_by(|left, right| left.id.cmp(&right.id));
    graph.nodes.truncate(limit);
    let keep: BTreeSet<String> = graph.nodes.iter().map(|node| node.id.clone()).collect();
    graph
        .edges
        .retain(|edge| keep.contains(&edge.source) && keep.contains(&edge.target));
    graph.truncated = true;
    graph
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LinkStatus {
    Resolved,
    Broken,
    Ambiguous,
}

impl LinkStatus {
    fn as_str(self) -> &'static str {
        match self {
            Self::Resolved => "resolved",
            Self::Broken => "broken",
            Self::Ambiguous => "ambiguous",
        }
    }
}

struct LinkRecord {
    source_id: String,
    kind: LinkKind,
    raw_target: String,
    status: LinkStatus,
    target_id: Option<String>,
}

struct GraphSource {
    summaries: Vec<NoteSummary>,
    indexed: BTreeSet<String>,
    tags: BTreeMap<String, BTreeSet<NoteId>>,
    links: Vec<LinkRecord>,
    include_unresolved: bool,
}

impl GraphSource {
    fn load(index: &VaultIndex, include_unresolved: bool) -> Result<Self, MicaError> {
        let summaries = list_notes(index, &NoteFilter::default())?;
        let indexed = summaries
            .iter()
            .map(|summary| summary.id.as_str().to_owned())
            .collect();
        Ok(Self {
            summaries,
            indexed,
            tags: index.tags().clone(),
            links: load_links(index),
            include_unresolved,
        })
    }

    fn initial_nodes(&self) -> BTreeMap<String, GraphNode> {
        self.summaries
            .iter()
            .map(|summary| {
                let id = summary.id.as_str().to_owned();
                let node = GraphNode {
                    id: id.clone(),
                    title: summary.title.clone(),
                    tags: summary.tags.clone(),
                    resolved: true,
                    kind: "note".to_owned(),
                };
                (id, node)
            })
            .collect()
    }

    fn export_full(&self) -> VaultGraph {
        let mut nodes = self.initial_nodes();
        let edges = self.collect_edges(|_| true, &mut nodes);
        VaultGraph {
            nodes: nodes.into_values().collect(),
            edges,
            truncated: false,
        }
    }

    fn export_global(&self) -> VaultGraph {
        let mut nodes = self.initial_nodes();
        let mut edges = self.collect_edges(|_| true, &mut nodes);
        for (tag, ids) in &self.tags {
            let tag_id = format!("#{tag}");
            nodes.entry(tag_id.clone()).or_insert_with(|| GraphNode {
                id: tag_id.clone(),
                title: tag_id.clone(),
                tags: vec![tag.clone()],
                resolved: true,
                kind: "tag".to_owned(),
            });
            for id in ids {
                edges.push(GraphEdge {
                    source: id.as_str().to_owned(),
                    target: tag_id.clone(),
                    kind: LinkKind::Wiki,
                    status: "resolved".to_owned(),
                    relation: "tag".to_owned(),
                });
            }
        }
        VaultGraph {
            nodes: nodes.into_values().collect(),
            edges,
            truncated: false,
        }
    }

    fn export_local(&self, center: &NoteId, depth: usize) -> VaultGraph {
        if !self.indexed.contains(center.as_str()) {
            return VaultGraph {
                nodes: Vec::new(),
                edges: Vec::new(),
                truncated: false,
            };
        }
        // `depth` bounds the resolved neighborhood only; unresolved edges from
        // visited sources are still added when `include_unresolved` is set.
        let visited = neighborhood(&self.links, center.as_str(), depth);
        let mut nodes = self.initial_nodes();
        nodes.retain(|id, _| visited.contains(id));
        let edges = self.collect_edges(
            |link| match link.status {
                LinkStatus::Resolved => {
                    let target_visited = link
                        .target_id
                        .as_deref()
                        .is_some_and(|target| visited.contains(target));
                    target_visited && visited.contains(&link.source_id)
                }
                _ => visited.contains(&link.source_id),
            },
            &mut nodes,
        );
        VaultGraph {
            nodes: nodes.into_values().collect(),
            edges,
            truncated: false,
        }
    }

    fn collect_edges(
        &self,
        keep: impl Fn(&LinkRecord) -> bool,
        nodes: &mut BTreeMap<String, GraphNode>,
    ) -> Vec<GraphEdge> {
        let mut edges = Vec::new();
        for link in &self.links {
            if !keep(link) {
                continue;
            }
            match (link.status, &link.target_id) {
                (LinkStatus::Resolved, Some(target_id)) => {
                    if target_id == &link.source_id {
                        continue;
                    }
                    edges.push(GraphEdge {
                        source: link.source_id.clone(),
                        target: target_id.clone(),
                        kind: link.kind,
                        status: link.status.as_str().to_owned(),
                        relation: "link".to_owned(),
                    });
                }
                (LinkStatus::Resolved, None) => {}
                _ if self.include_unresolved => {
                    self.add_virtual_node(nodes, &link.raw_target);
                    edges.push(GraphEdge {
                        source: link.source_id.clone(),
                        target: link.raw_target.clone(),
                        kind: link.kind,
                        status: link.status.as_str().to_owned(),
                        relation: "link".to_owned(),
                    });
                }
                _ => {}
            }
        }
        edges
    }

    fn add_virtual_node(&self, nodes: &mut BTreeMap<String, GraphNode>, raw_target: &str) {
        if self.indexed.contains(raw_target) {
            return;
        }
        nodes
            .entry(raw_target.to_owned())
            .or_insert_with(|| GraphNode {
                id: raw_target.to_owned(),
                title: raw_target.to_owned(),
                tags: Vec::new(),
                resolved: false,
                kind: "note".to_owned(),
            });
    }
}

fn load_links(index: &VaultIndex) -> Vec<LinkRecord> {
    let mut links = Vec::new();
    for source_id in index.notes().keys() {
        for outgoing in index.outgoing_links(source_id) {
            let (status, target_id) = match &outgoing.resolution {
                LinkResolution::Resolved { target, .. } => {
                    (LinkStatus::Resolved, Some(target.as_str().to_owned()))
                }
                LinkResolution::Broken => (LinkStatus::Broken, None),
                LinkResolution::Ambiguous { .. } => (LinkStatus::Ambiguous, None),
            };
            links.push(LinkRecord {
                source_id: source_id.as_str().to_owned(),
                kind: outgoing.kind,
                raw_target: outgoing.raw_target.clone(),
                status,
                target_id,
            });
        }
    }
    links
}

fn neighborhood(links: &[LinkRecord], center: &str, depth: usize) -> BTreeSet<String> {
    let mut adjacency: BTreeMap<&str, BTreeSet<&str>> = BTreeMap::new();
    for link in links {
        if link.status != LinkStatus::Resolved {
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
