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
cargo run -p mica-cli -- tags ./notes                      # tag counts from the index
cargo run -p mica-cli -- init ./notes                      # interactive .mica.toml wizard
cargo run -p mica-cli -- init ./notes --yes                # non-interactive defaults
cargo run -p mica-cli -- index ./notes                     # sync derived .mica/index.db
cargo run -p mica-cli -- audit ./notes                     # health report (add --json for JSON)
cargo run -p mica-cli -- search "query" ./notes            # FTS (add --fuzzy, --tag, --limit, --json)
cargo run -p mica-cli -- backlinks note.md ./notes         # notes linking to note.md (add --json)
cargo run -p mica-cli -- graph ./notes                     # vault graph (add --center, --depth, --include-unresolved, --json)

# Write commands (format-preserving, atomic, index-synced)
cargo run -p mica-cli -- new "My Note" ./notes             # create (--path, --folder, --tag, --alias, --format, --body, --date, --json)
cargo run -p mica-cli -- edit note.md ./notes --add-tag rust --toggle-task 0 --append "More"
cargo run -p mica-cli -- rename old.md new.md ./notes --dry-run  # preview link rewrites (--json)
cargo run -p mica-cli -- rename old.md new.md ./notes    # rewrite links and move atomically (--json)

# Web panel (serves the embedded UI + JSON API on 127.0.0.1:7717)
cargo run -p mica-cli -- serve --root ./notes
cargo run -p mica-cli -- serve ./notes --port 7717

# `serve` syncs the index on startup and watches the vault: new or edited notes
# are incrementally re-indexed, and `.mica.toml` changes reload config and watcher.
# Write endpoints update files atomically and sync the index before responding.
```

## API

| Endpoint | Query parameters | Description |
| --- | --- | --- |
| `GET /api/notes` | `tag`, `path_prefix`, `sort` (`path`\|`title`\|`updated`\|`created`), `limit`, `offset` | List notes with metadata |
| `GET /api/note/<path>` | — | One note: content, tags, dates, links, resolved backlinks, outgoing links, headings, tasks |
| `GET /api/search` | `q`, `mode` (`fts`\|`fuzzy`, default `fts`), `tag`, `limit` (default 20) | Full-text or fuzzy search with snippets |
| `GET /api/tags` | — | Tag counts from the index |
| `GET /api/graph` | `center`, `depth`, `include_unresolved` | Link graph (full vault or local neighborhood) |
| `GET /api/audit` | — | Vault health report (broken/ambiguous links, orphans, missing assets) |
| `POST /api/notes` | — | Create a note from JSON (`title`, optional `path`, `folder`, `tags`, `aliases`, `format`, `body`, `date`); `201 Created`, `409` if it already exists, `400` for invalid `.md` path or format |
| `PATCH /api/note/<path>` | — | Patch frontmatter, toggle a task (`toggle_task: {index, checked?}`) and/or `append` body text; returns the updated detail; `400` on empty/malformed/out-of-range requests, `404` if missing |
| `POST /api/rename` | — | JSON `{from, to, dry_run?}`; returns a `RenamePlan` when `dry_run: true` (no disk changes) or a `RenameReport`; `409 Conflict` on ambiguous links or existing target |

## Web dev

```sh
cd crates/mica-web
bun install
bun run dev        # proxies /api to http://127.0.0.1:7717
bun run build      # writes dist/, which rust-embed compiles into the binary
```
