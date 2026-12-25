//! Public-API tests for relational, graph and detail queries.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fs;
use std::path::Path;

use mica_core::{
    Backlink, DiagnosticKind, GraphOptions, LinkKind, LinkResolution, NoteId, OutgoingLink,
    TagCount, TaskFilter, TokenizerKind, VaultConfig, VaultIndex, VaultStore, backlinks,
    export_graph, get_note_detail, list_tags, list_tasks, outgoing_links,
};
use tempfile::TempDir;

const ALPHA: &str = "\
---
title: Alpha
tags: [rust]
---
# Alpha

Duplicate tag #rust and [[beta#Intro|B Alias]] plus [Beta](beta.md).
Relative [Gamma](dir/gamma.md), broken [[missing]] and ambiguous [[dup]].

- [x] done task
- [ ] open task

![diagram](assets/diagram.png)
![[embed.png]]
";

const BETA: &str = "\
---
title: Beta
tags: [rust, shared]
---
# Beta

## Intro

Back to [[alpha]].

- [ ] beta task
";

const GAMMA: &str = "\
---
title: Gamma
tags: [shared, zeta]
---
# Gamma

Link to [[beta]] and [[delta]].

- [ ] gamma task
";

const DELTA: &str = "\
---
title: Delta
---
# Delta

Leaf note.
";

const DUP_A: &str = "\
---
title: Dup A
---
# Dup A

First duplicate stem.
";

const DUP_B: &str = "\
---
title: Dup B
---
# Dup B

Second duplicate stem.
";

const LOOP: &str = "\
---
title: Loop
---
# Loop

[[loop]]
";

const UNCLOSED: &str = "\
---
title: Unclosed
# Unclosed

Body without closing delimiter.
";

fn write_file(root: &Path, rel: &str, content: &str) {
    let path = root.join(rel);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(path, content).unwrap();
}

fn setup() -> (TempDir, VaultStore, VaultIndex) {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    write_file(root, "alpha.md", ALPHA);
    write_file(root, "beta.md", BETA);
    write_file(root, "dir/gamma.md", GAMMA);
    write_file(root, "dir/delta.md", DELTA);
    write_file(root, "a/dup.md", DUP_A);
    write_file(root, "b/dup.md", DUP_B);
    write_file(root, "loop.md", LOOP);
    write_file(root, "unclosed.md", UNCLOSED);
    let store = VaultStore::new(root, &VaultConfig::default()).unwrap();
    let (index, _) = VaultIndex::build(&store, TokenizerKind::CjkBigram).unwrap();
    (dir, store, index)
}

fn note_id(raw: &str) -> NoteId {
    NoteId::new(raw).unwrap()
}

fn tag_pairs(tags: &[TagCount]) -> Vec<(&str, usize)> {
    tags.iter()
        .map(|entry| (entry.tag.as_str(), entry.count))
        .collect()
}

#[test]
fn list_tags_counts_distinct_notes_and_sorts() {
    let (_dir, _store, index) = setup();
    let tags = list_tags(&index).unwrap();
    assert_eq!(
        tag_pairs(&tags),
        vec![("rust", 2), ("shared", 2), ("zeta", 1)]
    );
}

#[test]
fn outgoing_links_reconstructs_every_resolution_kind() {
    let (_dir, _store, index) = setup();
    let links = outgoing_links(&index, &note_id("alpha.md")).unwrap();
    assert_eq!(links.len(), 5);
    assert_eq!(
        links[0],
        OutgoingLink {
            kind: LinkKind::Wiki,
            raw_target: "beta".to_owned(),
            heading: Some("Intro".to_owned()),
            alias: Some("B Alias".to_owned()),
            resolution: LinkResolution::Resolved {
                target: note_id("beta.md"),
                heading: Some("Intro".to_owned()),
            },
            span: links[0].span,
        }
    );
    assert_eq!(links[1].kind, LinkKind::Markdown);
    assert_eq!(links[1].raw_target, "beta.md");
    assert_eq!(links[1].alias.as_deref(), Some("Beta"));
    assert_eq!(
        links[1].resolution,
        LinkResolution::Resolved {
            target: note_id("beta.md"),
            heading: None,
        }
    );
    assert_eq!(
        links[2].resolution,
        LinkResolution::Resolved {
            target: note_id("dir/gamma.md"),
            heading: None,
        }
    );
    assert_eq!(links[3].raw_target, "missing");
    assert_eq!(links[3].resolution, LinkResolution::Broken);
    assert_eq!(
        links[4].resolution,
        LinkResolution::Ambiguous {
            candidates: vec![note_id("a/dup.md"), note_id("b/dup.md")],
        }
    );
}

#[test]
fn backlinks_lists_resolved_sources_in_order() {
    let (_dir, _store, index) = setup();
    let links: Vec<Backlink> = backlinks(&index, &note_id("beta.md")).unwrap();
    assert_eq!(links.len(), 3);
    let sources: Vec<&str> = links.iter().map(|link| link.source_id.as_str()).collect();
    assert_eq!(sources, vec!["alpha.md", "alpha.md", "dir/gamma.md"]);
    assert_eq!(links[0].source_title, "Alpha");
    assert_eq!(links[0].raw_target, "beta");
    assert_eq!(links[0].heading.as_deref(), Some("Intro"));
    assert_eq!(links[0].alias.as_deref(), Some("B Alias"));
    assert_eq!(links[2].source_title, "Gamma");
    assert_eq!(links[2].raw_target, "beta");

    let alpha_links = backlinks(&index, &note_id("alpha.md")).unwrap();
    assert_eq!(alpha_links.len(), 1);
    assert_eq!(alpha_links[0].source_id.as_str(), "beta.md");
}

#[test]
fn get_note_detail_assembles_index_rows_and_content() {
    let (_dir, store, index) = setup();
    let detail = get_note_detail(&index, &store, &note_id("alpha.md"))
        .unwrap()
        .unwrap();
    assert_eq!(detail.summary.title, "Alpha");
    assert_eq!(detail.content, ALPHA);
    assert_eq!(detail.headings.len(), 1);
    assert_eq!(detail.headings[0].text, "Alpha");
    assert_eq!(detail.outgoing_links.len(), 5);
    assert_eq!(detail.backlinks.len(), 1);
    assert_eq!(detail.tasks.len(), 2);
    assert!(detail.tasks[0].checked);
    assert_eq!(detail.tasks[0].text, "done task");
    assert!(!detail.tasks[1].checked);
    assert_eq!(detail.assets.len(), 2);
    assert_eq!(detail.assets[0].target, "assets/diagram.png");
    assert_eq!(detail.assets[1].target, "embed.png");
    assert!(detail.diagnostics.is_empty());

    let unclosed = get_note_detail(&index, &store, &note_id("unclosed.md"))
        .unwrap()
        .unwrap();
    assert!(!unclosed.diagnostics.is_empty());
    assert!(
        unclosed
            .diagnostics
            .iter()
            .any(|diagnostic| diagnostic.kind == DiagnosticKind::UnclosedFrontmatter)
    );
    assert!(unclosed.diagnostics[0].span.is_some());

    let missing = get_note_detail(&index, &store, &note_id("ghost.md")).unwrap();
    assert!(missing.is_none());
}

#[test]
fn export_graph_full_vault_skips_self_loops() {
    let (_dir, _store, index) = setup();
    let graph = export_graph(&index, &GraphOptions::default()).unwrap();
    let node_ids: Vec<&str> = graph.nodes.iter().map(|node| node.id.as_str()).collect();
    assert_eq!(
        node_ids,
        vec![
            "a/dup.md",
            "alpha.md",
            "b/dup.md",
            "beta.md",
            "dir/delta.md",
            "dir/gamma.md",
            "loop.md",
            "unclosed.md",
        ]
    );
    assert!(graph.nodes.iter().all(|node| node.resolved));
    let alpha = graph
        .nodes
        .iter()
        .find(|node| node.id == "alpha.md")
        .unwrap();
    assert_eq!(alpha.title, "Alpha");
    assert_eq!(alpha.tags, vec!["rust".to_owned()]);

    let edge_pairs: Vec<(&str, &str, &str)> = graph
        .edges
        .iter()
        .map(|edge| {
            (
                edge.source.as_str(),
                edge.target.as_str(),
                edge.status.as_str(),
            )
        })
        .collect();
    assert_eq!(
        edge_pairs,
        vec![
            ("alpha.md", "beta.md", "resolved"),
            ("alpha.md", "beta.md", "resolved"),
            ("alpha.md", "dir/gamma.md", "resolved"),
            ("beta.md", "alpha.md", "resolved"),
            ("dir/gamma.md", "beta.md", "resolved"),
            ("dir/gamma.md", "dir/delta.md", "resolved"),
        ]
    );
    assert!(
        graph
            .edges
            .iter()
            .all(|edge| edge.source != edge.target && edge.status == "resolved")
    );
}

#[test]
fn export_graph_full_vault_includes_unresolved_virtual_nodes() {
    let (_dir, _store, index) = setup();
    let options = GraphOptions {
        include_unresolved: true,
        ..GraphOptions::default()
    };
    let graph = export_graph(&index, &options).unwrap();
    let node_ids: Vec<&str> = graph.nodes.iter().map(|node| node.id.as_str()).collect();
    assert_eq!(
        node_ids,
        vec![
            "a/dup.md",
            "alpha.md",
            "b/dup.md",
            "beta.md",
            "dir/delta.md",
            "dir/gamma.md",
            "dup",
            "loop.md",
            "missing",
            "unclosed.md",
        ]
    );
    let virtual_dup = graph.nodes.iter().find(|node| node.id == "dup").unwrap();
    assert!(!virtual_dup.resolved);
    assert_eq!(virtual_dup.title, "dup");
    assert!(virtual_dup.tags.is_empty());
    let missing_node = graph
        .nodes
        .iter()
        .find(|node| node.id == "missing")
        .unwrap();
    assert!(!missing_node.resolved);

    let unresolved: Vec<(&str, &str, &str)> = graph
        .edges
        .iter()
        .filter(|edge| edge.status != "resolved")
        .map(|edge| {
            (
                edge.source.as_str(),
                edge.target.as_str(),
                edge.status.as_str(),
            )
        })
        .collect();
    assert_eq!(
        unresolved,
        vec![
            ("alpha.md", "missing", "broken"),
            ("alpha.md", "dup", "ambiguous"),
        ]
    );
    assert_eq!(graph.edges.len(), 8);
}

#[test]
fn export_graph_local_neighborhood_bfs_depths() {
    let (_dir, _store, index) = setup();
    let center = note_id("alpha.md");

    let zero = export_graph(
        &index,
        &GraphOptions {
            center: Some(center.clone()),
            depth: Some(0),
            include_unresolved: false,
            ..GraphOptions::default()
        },
    )
    .unwrap();
    assert_eq!(
        zero.nodes.iter().map(|n| n.id.as_str()).collect::<Vec<_>>(),
        vec!["alpha.md"]
    );
    assert!(zero.edges.is_empty());

    let one = export_graph(
        &index,
        &GraphOptions {
            center: Some(center.clone()),
            depth: Some(1),
            include_unresolved: false,
            ..GraphOptions::default()
        },
    )
    .unwrap();
    assert_eq!(
        one.nodes.iter().map(|n| n.id.as_str()).collect::<Vec<_>>(),
        vec!["alpha.md", "beta.md", "dir/gamma.md"]
    );
    let one_edges: Vec<(&str, &str)> = one
        .edges
        .iter()
        .map(|edge| (edge.source.as_str(), edge.target.as_str()))
        .collect();
    assert_eq!(
        one_edges,
        vec![
            ("alpha.md", "beta.md"),
            ("alpha.md", "beta.md"),
            ("alpha.md", "dir/gamma.md"),
            ("beta.md", "alpha.md"),
            ("dir/gamma.md", "beta.md"),
        ]
    );

    let two = export_graph(
        &index,
        &GraphOptions {
            center: Some(center.clone()),
            depth: Some(2),
            include_unresolved: false,
            ..GraphOptions::default()
        },
    )
    .unwrap();
    assert_eq!(
        two.nodes.iter().map(|n| n.id.as_str()).collect::<Vec<_>>(),
        vec!["alpha.md", "beta.md", "dir/delta.md", "dir/gamma.md"]
    );
    assert_eq!(two.edges.len(), 6);

    let default_depth = export_graph(
        &index,
        &GraphOptions {
            center: Some(center.clone()),
            depth: None,
            include_unresolved: true,
            ..GraphOptions::default()
        },
    )
    .unwrap();
    assert_eq!(default_depth.edges.len(), 7);
    assert!(
        default_depth
            .nodes
            .iter()
            .any(|node| node.id == "missing" && !node.resolved)
    );
    assert!(
        default_depth
            .nodes
            .iter()
            .any(|node| node.id == "dup" && !node.resolved)
    );

    let zero_unresolved = export_graph(
        &index,
        &GraphOptions {
            center: Some(center),
            depth: Some(0),
            include_unresolved: true,
            ..GraphOptions::default()
        },
    )
    .unwrap();
    assert_eq!(
        zero_unresolved
            .nodes
            .iter()
            .map(|n| n.id.as_str())
            .collect::<Vec<_>>(),
        vec!["alpha.md", "dup", "missing"]
    );
    assert_eq!(zero_unresolved.edges.len(), 2);
}

#[test]
fn export_graph_local_neighborhood_limits_unresolved_to_visited_sources() {
    let (_dir, _store, index) = setup();
    let graph = export_graph(
        &index,
        &GraphOptions {
            center: Some(note_id("dir/delta.md")),
            depth: Some(1),
            include_unresolved: true,
            ..GraphOptions::default()
        },
    )
    .unwrap();
    assert_eq!(
        graph
            .nodes
            .iter()
            .map(|n| n.id.as_str())
            .collect::<Vec<_>>(),
        vec!["dir/delta.md", "dir/gamma.md"]
    );
    let edges: Vec<(&str, &str)> = graph
        .edges
        .iter()
        .map(|edge| (edge.source.as_str(), edge.target.as_str()))
        .collect();
    assert_eq!(edges, vec![("dir/gamma.md", "dir/delta.md")]);
}

#[test]
fn export_graph_local_neighborhood_unknown_center_is_empty() {
    let (_dir, _store, index) = setup();
    let graph = export_graph(
        &index,
        &GraphOptions {
            center: Some(note_id("ghost.md")),
            depth: Some(2),
            include_unresolved: true,
            ..GraphOptions::default()
        },
    )
    .unwrap();
    assert!(graph.nodes.is_empty());
    assert!(graph.edges.is_empty());
}

#[test]
fn list_tasks_filters_by_checked_note_tag_and_combination() {
    let (_dir, _store, index) = setup();
    let all = list_tasks(&index, &TaskFilter::default()).unwrap();
    let all_keys: Vec<(&str, &str, bool)> = all
        .iter()
        .map(|task| (task.note_id.as_str(), task.text.as_str(), task.checked))
        .collect();
    assert_eq!(
        all_keys,
        vec![
            ("alpha.md", "done task", true),
            ("alpha.md", "open task", false),
            ("beta.md", "beta task", false),
            ("dir/gamma.md", "gamma task", false),
        ]
    );
    assert_eq!(all[0].note_title, "Alpha");

    let checked = list_tasks(
        &index,
        &TaskFilter {
            checked: Some(true),
            ..TaskFilter::default()
        },
    )
    .unwrap();
    assert_eq!(checked.len(), 1);
    assert_eq!(checked[0].text, "done task");

    let unchecked = list_tasks(
        &index,
        &TaskFilter {
            checked: Some(false),
            ..TaskFilter::default()
        },
    )
    .unwrap();
    assert_eq!(unchecked.len(), 3);

    let by_note = list_tasks(
        &index,
        &TaskFilter {
            note_id: Some(note_id("alpha.md")),
            ..TaskFilter::default()
        },
    )
    .unwrap();
    assert_eq!(by_note.len(), 2);

    let by_tag = list_tasks(
        &index,
        &TaskFilter {
            tag: Some("rust".to_owned()),
            ..TaskFilter::default()
        },
    )
    .unwrap();
    assert_eq!(by_tag.len(), 3);

    let combined = list_tasks(
        &index,
        &TaskFilter {
            checked: Some(false),
            tag: Some("rust".to_owned()),
            ..TaskFilter::default()
        },
    )
    .unwrap();
    assert_eq!(
        combined
            .iter()
            .map(|task| task.text.as_str())
            .collect::<Vec<_>>(),
        vec!["open task", "beta task"]
    );

    let zeta = list_tasks(
        &index,
        &TaskFilter {
            tag: Some("zeta".to_owned()),
            checked: None,
            note_id: None,
        },
    )
    .unwrap();
    assert_eq!(zeta.len(), 1);
    assert_eq!(zeta[0].text, "gamma task");
}
