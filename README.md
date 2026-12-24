# Mica

A local-first Markdown knowledge base: thin layers of notes, peeled apart and linked together.

## Layout

- `crates/mica-core` — Rust library: parses Markdown into metadata (frontmatter, tags, dates, `[[links]]`, backlinks TBD)
- `crates/mica-cli` — `mica` CLI for simple management
- `crates/mica-web` — (planned) React web panel

## Usage

```sh
cargo test
cargo run -p mica-cli -- parse note.md
cargo run -p mica-cli -- tags ./notes
```
