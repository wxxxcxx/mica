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
- Web (`mica-web`): TanStack Router file routes over a shared layout (see ADR 0020), Notion-like Tiptap block editor (see ADR 0018/0019), file tree, search, graph, tags, inbox, templates, attachments, trash, vault health, version history, settings. Chinese and English, English by default. The graph page is global at full depth with no depth control; the local graph lives in the editor's right panel at fixed depth 1. Vault layout: system files under `.mica/` (`.mica/config.toml`, `.mica/templates/`), user content in visible `Inbox/` and `Assets/` directories (configurable; see ADR 0012) — the old `.mica.toml` / `inbox/` / `assets/` layout is migrated on vault open, and no feature is labelled "coming soon" in the UI.

## Editing model

The editor is a Notion-style block editor on Tiptap (ADR 0018/0019), superseding the earlier hybrid scheme (ADR 0010) where structural blocks switched to Markdown source on click. Markdown files stay the single source of truth: saving re-serialises the whole body (frontmatter is split off and reattached verbatim), and notes containing constructs that would be corrupted (footnotes, raw HTML, `<details>`) are guarded into full-source mode, which remains the fallback. Wikilinks follow Obsidian syntax without heading links. No text color or font-size features: Markdown cannot express them.

## Non-goals

Export, MCP, multi-user, sharing, code execution blocks, database/table views, daily notes, heading links.
