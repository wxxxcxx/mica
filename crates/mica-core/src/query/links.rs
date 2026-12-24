//! Outgoing link and backlink queries over the derived index.

use rusqlite::params;
use serde::{Deserialize, Serialize};

use crate::error::MicaError;
use crate::index::{VaultIndex, read_span};
use crate::model::{LinkKind, NoteId, Span};
use crate::resolve::LinkResolution;

/// One outgoing link occurrence with its index-time resolution.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OutgoingLink {
    pub kind: LinkKind,
    pub raw_target: String,
    pub heading: Option<String>,
    pub alias: Option<String>,
    pub resolution: LinkResolution,
    pub span: Span,
}

/// One resolved link pointing at a note from a source note.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Backlink {
    pub source_id: NoteId,
    pub source_title: String,
    pub raw_target: String,
    pub heading: Option<String>,
    pub alias: Option<String>,
    pub span: Span,
}

/// List outgoing links of a note in document order.
pub fn outgoing_links(index: &VaultIndex, id: &NoteId) -> Result<Vec<OutgoingLink>, MicaError> {
    let conn = index.connection();
    let mut stmt = conn.prepare(
        "SELECT kind, raw_target, target_heading, alias, status, target_id, candidates_json, \
         span_start, span_end FROM links WHERE source_id = ?1 ORDER BY ord ASC",
    )?;
    let mut rows = stmt.query(params![id.as_str()])?;
    let mut links = Vec::new();
    while let Some(row) = rows.next()? {
        let kind: String = row.get(0)?;
        let heading: Option<String> = row.get(2)?;
        let status: String = row.get(4)?;
        let target_id: Option<String> = row.get(5)?;
        let candidates_json: Option<String> = row.get(6)?;
        let resolution = parse_resolution(
            LinkStatus::parse(&status),
            target_id,
            candidates_json.as_deref(),
            &heading,
        )?;
        links.push(OutgoingLink {
            kind: parse_link_kind(&kind),
            raw_target: row.get(1)?,
            heading,
            alias: row.get(3)?,
            resolution,
            span: read_span(row.get(7)?, row.get(8)?),
        });
    }
    Ok(links)
}

/// List resolved links from other notes that point at `id`.
pub fn backlinks(index: &VaultIndex, id: &NoteId) -> Result<Vec<Backlink>, MicaError> {
    let conn = index.connection();
    let mut stmt = conn.prepare(
        "SELECT links.source_id, notes.title, links.raw_target, links.target_heading, \
         links.alias, links.span_start, links.span_end \
         FROM links JOIN notes ON notes.id = links.source_id \
         WHERE links.status = 'resolved' AND links.target_id = ?1 \
         ORDER BY links.source_id ASC, links.ord ASC",
    )?;
    let mut rows = stmt.query(params![id.as_str()])?;
    let mut links = Vec::new();
    while let Some(row) = rows.next()? {
        links.push(Backlink {
            source_id: NoteId::new(row.get::<_, String>(0)?)?,
            source_title: row.get(1)?,
            raw_target: row.get(2)?,
            heading: row.get(3)?,
            alias: row.get(4)?,
            span: read_span(row.get(5)?, row.get(6)?),
        });
    }
    Ok(links)
}

/// Index-time status of a link row.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LinkStatus {
    Resolved,
    Broken,
    Ambiguous,
}

impl LinkStatus {
    pub(crate) fn parse(raw: &str) -> Self {
        match raw {
            "resolved" => Self::Resolved,
            "ambiguous" => Self::Ambiguous,
            _ => Self::Broken,
        }
    }

    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Resolved => "resolved",
            Self::Broken => "broken",
            Self::Ambiguous => "ambiguous",
        }
    }
}

fn parse_resolution(
    status: LinkStatus,
    target_id: Option<String>,
    candidates_json: Option<&str>,
    heading: &Option<String>,
) -> Result<LinkResolution, MicaError> {
    match status {
        LinkStatus::Resolved => match target_id {
            Some(raw) => Ok(LinkResolution::Resolved {
                target: NoteId::new(raw)?,
                heading: heading.clone(),
            }),
            None => Ok(LinkResolution::Broken),
        },
        LinkStatus::Ambiguous => {
            let candidates = candidates_json
                .and_then(|raw| serde_json::from_str::<Vec<NoteId>>(raw).ok())
                .unwrap_or_default();
            Ok(LinkResolution::Ambiguous { candidates })
        }
        _ => Ok(LinkResolution::Broken),
    }
}

pub(crate) fn parse_link_kind(raw: &str) -> LinkKind {
    match raw {
        "markdown" => LinkKind::Markdown,
        _ => LinkKind::Wiki,
    }
}
