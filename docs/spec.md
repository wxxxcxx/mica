# Mica product spec

Mica is a single-user, self-hosted Markdown knowledge base. A plain folder of Markdown files (the Vault) is the single source of truth; a Rust core derives metadata, links, and search; a CLI manages it; the CLI embeds a React Web panel in one binary.

## Principles

- Files are the data. No database as truth, no export feature (copy the Vault), version history via Git.
- Single user, single Vault. No sharing, no multi-user, no Vault switching.
- Agents use the CLI plus a CLI skill document, not MCP. CLI and HTTP API are one-to-one: new capability lands in core first, then both surfaces with identical parameters and JSON.
- Zero-config startup. Configuration layers: command line > environment > Vault config file > built-in defaults. Credentials come only from environment/command line, never from Vault files.
- Manual triggers only: index rebuild and empty-trash are explicit actions, never scheduled.

## Surfaces

- Core (`mica-core`): parsing, in-memory index (parallel scan, BM25, atomic swap), write transactions with CAS, watcher incremental updates, Git auto-commit hook, templates, audit.
- CLI (`mica`): local mode against core, remote mode (`--server` / `MICA_SERVER`) as API client with one API token.
- Web (`mica-web`): TanStack Router file routes over a shared layout (see ADR 0020), Notion-like block editor with hybrid editing (see ADR 0010), file tree, search, graph, tags, inbox, templates, attachments, trash, vault health, version history, settings. Chinese and English, English by default.

## Editing model

Simple blocks (paragraph, heading, list, task, quote) are WYSIWYG. Structural blocks (table, code, Mermaid, math, callout) edit as Markdown source and render on blur. Wikilinks follow Obsidian syntax without heading links. No text color or font-size features: Markdown cannot express them.

## Non-goals

Export, MCP, multi-user, sharing, code execution blocks, database/table views, daily notes, heading links.
