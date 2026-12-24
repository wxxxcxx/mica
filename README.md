# Mica

A local-first Markdown knowledge base: thin layers of notes, peeled apart and linked together.

## Layout

- `crates/mica-core` — Rust library: parses Markdown into metadata (frontmatter, tags, dates, `[[links]]`)
- `crates/mica-cli` — `mica` CLI + embedded axum web server
- `crates/mica-web` — React + TypeScript + Tailwind + shadcn/ui panel (Vite build, embedded into the binary via `rust-embed`)

## Usage

```sh
cargo test

# CLI
cargo run -p mica-cli -- parse note.md
cargo run -p mica-cli -- tags ./notes
cargo run -p mica-cli -- init ./notes          # interactive .mica.toml wizard
cargo run -p mica-cli -- init ./notes --yes    # non-interactive defaults
cargo run -p mica-cli -- index ./notes         # sync derived .mica/index.db
cargo run -p mica-cli -- audit ./notes         # health report (add --json for JSON)

# Web panel (serves the embedded UI + JSON API on 127.0.0.1:7717)
cargo run -p mica-cli -- serve --root ./notes
cargo run -p mica-cli -- serve --root ./notes --port 7717
```

## API

- `GET /api/notes` — list notes with metadata
- `GET /api/note/<path>` — one note: content, tags, dates, links, backlinks
- `GET /api/tags` — tag counts
- `GET /api/graph` — link graph (nodes + edges)

## Web dev

```sh
cd crates/mica-web
bun install
bun run dev        # proxies /api to http://127.0.0.1:7717
bun run build      # writes dist/, which rust-embed compiles into the binary
```
