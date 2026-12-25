# Mica

A local-first Markdown knowledge base: plain `.md` files as the single source of truth, backed by an in-memory Rust index, a single-binary web server, and an agent-friendly CLI.

## Highlights

- **Markdown is the only source of truth** — no SQLite, no on-disk cache, zero vault lock-in.
- **Pure in-memory index** — Rayon-parallel parsing + in-RAM `tantivy` BM25 search (configurable CJK/trigram/Unicode tokenizers) + `arc-swap` atomic rebuilds.
- **Format-preserving atomic writes** — YAML, TOML (`toml_edit` keeps comments & key order), and JSON frontmatter; safe rename/move with link rewriting and ambiguity refusal.
- **Complete vault primitives** — soft-delete trash, managed attachments, inbox capture & promotion, vault-wide tag ops & `#tag` search, unlinked mentions, first-class `cover`/`icon`, file-based templates, and opt-in Git version history with silent debounced auto-commit.
- **Zero-config local start, ready for remote & agents** — works with no config file on localhost; single-user auth + `Authorization: Bearer` token + CLI `--server` remote forwarding + companion [Agent CLI Skill](./docs/skills/mica-cli/SKILL.md) (no MCP required).
- **Hybrid block editing (desktop + mobile)** — simple blocks (paragraph, headings, lists, tasks, quotes) are edited inline WYSIWYG; structural blocks (tables, code, Mermaid, math, callouts) open a monospace, syntax-highlighted Markdown source editor on click with blur/Esc return, table Tab navigation and placeholder selection after slash insertion. Includes grouped `/` menu with bilingual fuzzy filtering, full-document source mode via command palette/shortcut, session-merged undo/redo, multi-line paste parsing, and mobile full-width source editing with a keyboard-aware symbol toolbar; tap-to-select block actions and long-press drag reorder are preserved.

## Quick Start

```sh
# Run the test suite
cargo test --workspace

# Create and search notes directly against a local folder (no server needed)
cargo run -p mica-cli -- new "Architecture Notes" ./vault --tag rust
cargo run -p mica-cli -- search "architecture" ./vault
cargo run -p mica-cli -- search "#rust" ./vault

# Start the embedded web panel and HTTP API (default http://127.0.0.1:7717)
cargo run -p mica-cli -- serve ./vault
```

No config file is required to start; saving settings in the web panel writes only non-default overrides to `.mica/config.toml`.

## Architecture

```mermaid
flowchart LR
    Vault["Markdown Vault (.md, Inbox/, Assets/, .mica/config.toml, .mica/templates/, .mica/trash/)"]
    Core["mica-core\nparse · in-memory Index (tantivy + graph) · LiveVault · edit/trash/attachments/inbox/templates/history"]
    CLI["mica CLI\nlocal direct OR --server remote forwarding"]
    Serve["mica serve (axum)\nHTTP API · single-user auth · rust-embed Web SPA"]
    Watcher["Read-only Watcher\nincremental index · flags needs_rebuild"]
    Git["Opt-in Git History\n5m quiet debounce auto-commit"]

    Vault <--> Core
    Core <--> CLI
    Core <--> Serve
    CLI -. "HTTP + Bearer token" .-> Serve
    Vault --> Watcher --> Core
    Serve --> Git --> Vault
```

Core design decisions (full rationale in [`GLOSSARY.md`](./GLOSSARY.md) and [`docs/adr/`](./docs/adr/)):

1. **In-memory Index (`ADR-0001`)** — rebuilt from Markdown on startup (`mica serve`) or per command (`mica` CLI); never persisted to disk.
2. **Read-only Watcher (`ADR-0002`)** — external edits only update the in-memory Index; links are rewritten only by explicit `rename`/`mv` operations. Large batches (50+ files) or watcher errors set `needs_rebuild` in `GET /api/index` for manual `POST /api/reindex` rather than auto-rebuilding.
3. **Format-preserving Atomic Writes (`ADR-0003`)** — writes patch byte spans atomically and refuse malformed frontmatter.
4. **Refuse Ambiguous Renames (`ADR-0004`)** — note and folder moves abort with `409 Conflict` if any ambiguous link references a moved note.
5. **Strict Config / Auth Separation (`ADR-0007`)** — `.mica/config.toml` is vault config (tracked by Git when history is enabled); `[auth]` credentials never enter it.
6. **CLI over MCP (`ADR-0008`)** — local and remote agents share the same `mica` CLI (`--json`) and HTTP API instead of a separate MCP protocol layer.
7. **Plain-File Templates (`ADR-0009`)** — templates live in the fixed `.mica/templates/` directory, use pure `{{var}}` substitution (no scripting), and stay out of the Index/graph/folder tree because `.mica/` is always hidden and never indexed.

## Configuration & Authentication

### Vault Config (`.mica/config.toml`)

Precedence: **CLI flags > Environment variables (`MICA_*`) > `.mica/config.toml` > Built-in defaults**.
`GET /api/config` returns each field's effective value and provenance (`cli | env | file | default`); `PUT /api/config` writes only non-default values to `.mica/config.toml` and returns `409 Conflict` for fields overridden by env or CLI.

| Key | Default | Environment Variable | Purpose |
| --- | --- | --- | --- |
| `timezone` | `"Asia/Shanghai"` | `MICA_TIMEZONE` | Vault IANA time zone for template dates, inbox naming and date grouping (display stays caller-local) |
| `locale` | `"zh-CN"` | `MICA_LOCALE` | Vault language for localized template text such as `{{weekday}}` (`zh-CN` or `en`) |
| `frontmatter_format` | `"yaml"` | `MICA_FRONTMATTER_FORMAT` | Default format for new notes (`yaml`, `toml`, `json`, `none`) |
| `ignore` | `[]` | `MICA_IGNORE` | Comma-separated ignore globs (`.git`, `.mica`, `node_modules`, `target`, hidden dirs always ignored) |
| `search.tokenizer` | `"cjk_bigram"` | `MICA_SEARCH_TOKENIZER` | BM25 tokenizer (`cjk_bigram`, `trigram`, `unicode61`) |
| `search.aliases` | `true` | `MICA_SEARCH_ALIASES` | Include note aliases in search matching |
| `search.tags` | `true` | `MICA_SEARCH_TAGS` | Include note tags in search matching |
| `search.attachments` | `false` | `MICA_SEARCH_ATTACHMENTS` | Include plain-text attachments under `attachments.directory` (≤1 MiB each; PDF extraction is not supported) |
| `naming.template` | `"{{slug}}"` | `MICA_NAMING_TEMPLATE` | Filename pattern for new notes (`{{slug}}`, `{{title}}`, `{{date}}`) |
| `attachments.directory` | `"Assets"` | `MICA_ATTACHMENTS_DIRECTORY` (legacy `MICA_ATTACHMENTS_DIR` still read) | Managed attachment directory inside the vault (visible folder; renaming only affects future uploads) |
| `inbox.directory` | `"Inbox"` | `MICA_INBOX_DIRECTORY` | Inbox capture directory inside the vault (visible folder; archive is `<inbox.directory>/archive`; renaming only affects future captures) |
| `templates.directory` | `".mica/templates"` | — | Fixed, read-only: templates always live inside `.mica/` (hidden, never indexed); setting any other value is rejected |
| `attachments.paste_image` | `true` | `MICA_ATTACHMENTS_PASTE_IMAGE` | Allow unnamed pasted images to be saved with timestamp names |
| `history.remote` | `null` | `MICA_HISTORY_REMOTE` | Optional auto-push target: `https`/`http`/`ssh`/`git`/`git+ssh`/`ssh+git` URL, scp-like `[user@]host:path`, plain remote name, or local path; option-like values, `scheme::` transport helpers, unsupported schemes, protocol-relative values and whitespace are rejected |
| `history.auto_push` | `false` | `MICA_HISTORY_AUTO_PUSH` | Opt-in push after auto-commit (`true`/`false`). If `history.auto_push` or `history.remote` comes from `.mica/config.toml`, pushing requires deployment confirmation via `MICA_HISTORY_AUTO_PUSH=1`; otherwise mica only commits locally and reports the blocked reason in history status / `auto_push_blocked_reason` |
| `history.auto_commit` | `true` | `MICA_HISTORY_AUTO_COMMIT` | Core post-write hook records pending edits and commits after the 5-minute quiet period from CLI or serve (`true`/`false`) |
| `folders` | `{}` | — | Folder path → icon table stored in `.mica/config.toml` (legacy `.mica/folder-icons.toml` migrates on read) |

**Vault layout**: the vault root holds only notes plus the visible `Inbox/` and `Assets/`
directories (both renameable via `inbox.directory` / `attachments.directory`; relative paths
only, no `..`, no hidden segments, and the two must not overlap each other or `.mica/`).
Everything system-owned lives in `.mica/`: `config.toml`, `templates/`, trash and runtime
state. `.mica/` is always hidden from the folder tree and never indexed or searched; this
cannot be configured off. Renaming `Inbox`/`Assets` in settings only affects future
captures/uploads — existing files stay where they are.

**Legacy migration**: opening an old vault migrates it automatically and idempotently —
`.mica.toml` moves to `.mica/config.toml` (if both exist the new file wins and the legacy
file is parked at `.mica/legacy-config.toml`, never overwritten; if that name is taken the
legacy file stays in place and is ignored), `templates/` (or a legacy `[templates] dir`
target) moves file-by-file into `.mica/templates/` (destination conflicts are never
overwritten and are retried on the next open), and `inbox/`/`assets/` rename to
`Inbox/`/`Assets/` unless explicitly configured or the new name already exists (both names
existing keeps both). Markdown references to renamed directories are rewritten. Legacy
`attachments.dir` is read and rewritten as `attachments.directory`; an explicitly
configured lowercase `inbox`/`assets` is honored and not renamed. After migration a
`templates/` folder created later is an ordinary visible folder.

**Version history auto-commit**: when Git history is initialized and `history.auto_commit` is on, core write hooks record a pending marker in `.mica/auto-commit.pending`. CLI one-shot commands do not block on the quiet period; the next CLI invocation or the serve daemon commits once 5 minutes have elapsed. Commit messages use the vault time zone (`mica: YYYY-MM-DD HH:MM, N files changed`), author `mica <mica@localhost>`, and skip in-progress Git operations until retry. Attachments and `.mica/` state remain excluded from version history; Markdown notes, `.mica/templates/**` and `.mica/config.toml` (including `[folders]`) are tracked — the managed `.gitignore` block ignores `.mica/*` and precisely re-allows those two paths. For untrusted vaults, file-sourced `history.auto_push`/`history.remote` never trigger an automatic push unless the deployment environment explicitly confirms with `MICA_HISTORY_AUTO_PUSH=1` (or `true`); the effective config keeps the local commit enabled, suppresses the push, and surfaces the reason through `auto_push_blocked_reason` and `push_error`/history status. All git subprocesses clear inherited `MICA_*` environment variables (credentials such as `MICA_PASSWORD` and `MICA_API_TOKEN`), disable repository hooks and `core.fsmonitor`, disable `ext::` transports, and pass remote arguments after `--`.

### Instance Authentication (Never on Disk)

Auth is single-user and optional on `127.0.0.1`. Binding a non-loopback `--host` (e.g. `0.0.0.0`) **requires** an API token or `mica serve` refuses to start. Credentials are read only from CLI flags and environment variables — never from `.mica/config.toml` or a vault file. Legacy `<vault>/.mica/auth.toml` files are ignored with a startup warning and must be deleted manually.

**Reverse proxy / tunnels**: exposing the panel through a reverse proxy, Tailscale Serve, or cloudflared **requires** credentials (`MICA_API_TOKEN`, or `MICA_USERNAME` + `MICA_PASSWORD`). With auth disabled, any `/api/*` (and static panel) request carrying `X-Forwarded-For`, `X-Forwarded-Proto`, or `Forwarded` is rejected with `403`, and a non-loopback host in `MICA_ALLOWED_HOSTS` / `--allowed-hosts` makes `mica serve` refuse to start. `MICA_TRUST_PROXY=true` (or `1`) overrides both refusals and must be enabled only when the proxy layer itself authenticates requests; forwarding headers are never accepted as credentials. Direct loopback access without forwarding headers keeps working without auth.

- **Sources** (highest first): `--auth-username` / `--auth-nickname` / `--auth-password` / `--api-token` → `MICA_USERNAME` / `MICA_NICKNAME` / `MICA_PASSWORD` / `MICA_API_TOKEN` → legacy aliases `MICA_AUTH_USERNAME` / `MICA_AUTH_NICKNAME` / `MICA_AUTH_PASSWORD` (blank values count as unset). The design names are canonical; `MICA_AUTH_*` remains accepted for compatibility.
- **Password login** requires both a username and a password; sessions expire after 7 days and login is rate-limited after 5 consecutive failures per source IP.
- **Host/Origin guard**: Host must be loopback, the serve bind address, or listed in `MICA_ALLOWED_HOSTS` (comma-separated); write requests with a foreign `Origin` are rejected with `403`.
- **Web panel**: password login via `POST /api/auth/login` sets an `HttpOnly; SameSite=Lax` session cookie (`Secure` behind `X-Forwarded-Proto: https`).
- **CLI / Agents**: pass `Authorization: Bearer <token>` via `MICA_API_TOKEN` (never as a CLI flag, to keep shell history clean). Plaintext HTTP to non-loopback, non-Tailscale hosts emits a warning because the token is not encrypted.

## CLI & Agent Usage

Every command works locally against a vault directory by default, and switches to remote API forwarding when `--server <url>` or `MICA_SERVER` is set (precedence: `--server` > `MICA_SERVER` > local; remote mode requires `MICA_API_TOKEN`). This includes `mica reindex`: without a server URL it rebuilds the local vault index directly; with a server URL it requires `MICA_API_TOKEN` and calls `POST /api/reindex`. Passing a local DIR argument together with a remote server is rejected explicitly.

```sh
# Notes & templates (`create` is an alias for `new`)
mica new "Sprint Plan" ./vault --template meeting --folder work --cover Assets/banner.png --icon 📋 --json
mica favorite ./vault/plan.md ./vault --json
mica list ./vault --favorite --json
mica duplicate ./vault/plan.md ./vault --json
mica template list ./vault --json
mica template show meeting ./vault
mica template new meeting --content "# {{title}}\n" --description "Meeting notes" ./vault --json
mica template edit meeting --content "# Updated {{title}}\n" ./vault --json
mica template copy meeting meeting-copy ./vault --json
mica template save work/sprint.md --name meeting ./vault
mica template delete meeting-copy ./vault --json

# Inbox quick capture, list & promote
mica capture "Follow up on parser benchmarks" ./vault --tag ideas --json
mica inbox list ./vault --json
mica inbox archive <id> ./vault --json
mica inbox list ./vault --archived --json
mica inbox unarchive <id> ./vault --json
mica inbox promote <id> --folder notes --title "Parser benchmarks" ./vault --json

# Search, tags, mentions, tasks & audit
mica search "benchmarks" ./vault --json
mica search "#rust" ./vault --json
mica graph ./vault --global --json
mica tags ./vault --details --json
mica tags rename old-tag new-tag ./vault --dry-run
mica tags merge target --from a --from b ./vault
mica mentions list note.md ./vault --json
mica mentions link note.md --source other.md --span 4:10 ./vault --json
mica tasks list ./vault --json
mica tasks toggle note.md 0 --checked true ./vault --json
mica backlinks note.md ./vault --json
mica audit ./vault --json

# Folders, move/rename, trash & attachments
mica folder create projects/2026 ./vault
mica folder icon projects/2026 🚀 ./vault --json
mica folder icon projects/2026 --clear ./vault --json
mica folder delete projects/2026 ./vault --json
mica rename note.md --title "New Title" ./vault --json
mica mv projects archive/projects ./vault --dry-run
mica trash list ./vault --json
mica trash restore <id> ./vault
mica trash purge <id> ./vault --json
mica attachments list ./vault --json
mica attachments upload photo.png ./vault --json
mica attachments delete Assets/photo.png ./vault --json
mica attachments cleanup-orphans ./vault --json

# Config & version history
mica config get ./vault --json
mica config set search.tags=false attachments.paste_image=false ./vault --json
mica history status ./vault --json
mica history init ./vault --json
mica history list note.md ./vault --json
mica history show note.md <rev> ./vault --json
mica history restore note.md <rev> --confirm ./vault --json

# Activity & audit repair
mica activity ./vault --limit 20 --json
mica audit repair <issue-id> --action remove-link ./vault --json

# Daemon & remote mode
mica serve ./vault --host 127.0.0.1 --port 7717 --reindex-interval 0 --auto-commit-debounce 300
MICA_SERVER=http://127.0.0.1:7717 MICA_API_TOKEN=secret mica search "#rust" --json
```

### Exit codes

Failures always print one line `mica: <message>` to stderr and leave stdout empty (including `--json` output). The process exit code classifies the failure:

| Exit code | Meaning | Remote HTTP status |
| --- | --- | --- |
| `0` | Success | 2xx |
| `1` | Generic or internal error (unclassified failures such as local I/O, config, or serialization errors) | other non-2xx statuses |
| `2` | Usage error: clap parse errors, post-clap argument/combination validation errors, local-only commands in remote mode, invalid/unsupported server URLs | 400 |
| `3` | Not found (note, folder, template, trash entry, or attachment) | 404 |
| `4` | Conflict (already exists, CAS hash mismatch, ambiguous rename, trash restore conflict, attachment in use) | 409 |
| `5` | Authentication failure, including missing or empty `MICA_API_TOKEN` in remote mode | 401, 403 |
| `6` | Network or service unavailable (DNS/connect/send/read/timeout failures, malformed HTTP response, server errors) | 500–599 |

For the complete command reference, `--json` output schemas, and agent workflows, see [`docs/skills/mica-cli/SKILL.md`](./docs/skills/mica-cli/SKILL.md).

### Templates

Templates are plain Markdown files under the fixed `.mica/templates/` directory (not configurable). Supported `{{var}}` substitutions on creation (unknown variables are kept verbatim):

- **Time**: `{{date}}`, `{{time}}`, `{{datetime}}`, `{{weekday}}`, `{{week}}` (ISO week), custom formats `{{date:YYYY/MM/DD}}` / `{{date:%Y-%m-%d}}`, and offsets `{{date:+1d}}`, `{{date:-1w}}`, `{{date:+1d:YYYY/MM/DD}}`. Dates use the vault `timezone` and weekday text uses the vault `locale`; explicit `--tz` / `--locale` (or API `tz_offset_minutes` / `locale`) override per request. Stored timestamps stay ISO 8601 UTC.
- **Note**: `{{title}}`, `{{filename}}`, `{{folder}}`.
- **Interactive**: `{{cursor}}` (stripped; first occurrence reported as `cursor_offset` in UTF-16 code units, matching Web/JS indexes), `{{clipboard}}` (empty if omitted).
- **Title & Frontmatter**: optional `title_format` generates the title; template `tags`, `aliases`, `icon`, `cover`, and extra fields are merged into the new note while `created`/`updated`/`title_format` are excluded. `description` is metadata for template listings; `use_count` is tracked in `.mica/template_usage.json` (never written into template files).

## HTTP API Overview

All `/api/*` routes (except `/api/auth/me`, `/api/auth/login`, `/api/auth/logout`) require a valid session cookie or Bearer token when auth is enabled.

| Area | Endpoints |
| --- | --- |
| **Notes** | `GET /api/notes` (`tag`, `favorite`) · `POST /api/notes` · `GET /api/note/{*path}` · `PATCH /api/note/{*path}` · `DELETE /api/note/{*path}` · `POST /api/notes/{id}/favorite` · `POST /api/notes/{id}/duplicate` |
| **Templates** | `GET /api/templates` · `POST /api/templates` · `POST /api/templates/new` · `GET /api/templates/{*name}` · `PUT /api/templates/{*name}` · `DELETE /api/templates/{*name}` · `POST /api/templates/copy` |
| **Inbox** | `GET /api/inbox` (`archived=true`) · `POST /api/inbox` · `POST /api/inbox/{id}/promote` · `POST /api/inbox/{id}/archive` · `POST /api/inbox/{id}/unarchive` |
| **Search & Graph** | `GET /api/search` (`fts`\|`fuzzy`\|`tag` or `#` prefix; hits carry `kind: note\|attachment`) · `GET /api/graph` (`scope=local\|global`, `center`, `depth`, `limit`, `truncated`) · `GET /api/audit` |
| **Tags & Tasks** | `GET /api/tags` · `GET /api/tags/details` · `POST /api/tags/rename` · `POST /api/tags/merge` · `DELETE /api/tags/{*tag}` · `GET /api/tasks` · `POST /api/tasks/toggle` |
| **Mentions** | `GET /api/mentions/{*path}` · `POST /api/mentions/link/{*path}` |
| **Folders & Move** | `GET /api/folders` (`icons=true`) · `POST /api/folders` · `GET /api/folders/icons` · `GET /api/folders/tree` · `PUT /api/folders/icon` · `DELETE /api/folders/{*path}` · `POST /api/move` · `POST /api/rename` · `POST /api/rename-title` |
| **Trash** | `GET /api/trash` · `POST /api/trash/{id}/restore` · `DELETE /api/trash/{id}` · `POST /api/trash/empty` |
| **Attachments** | `GET /api/attachments` · `POST /api/attachments` (multi-file multipart) · `POST /api/attachments/cleanup-orphans` · `GET /api/asset/{*path}` · `DELETE /api/attachments/{*path}` |
| **Version History** | `GET /api/history/status` · `POST /api/history/init` · `GET /api/history/note/{*path}` · `GET /api/history/rev/{rev}/{*path}` · `POST /api/history/restore/{rev}/{*path}` |
| **Index & Config** | `GET /api/index` · `POST /api/reindex` · `GET /api/config` · `PUT /api/config` |
| **Activity & Audit repair** | `GET /api/activity` · `POST /api/audit/repair` |
| **Auth** | `GET /api/auth/me` · `POST /api/auth/login` · `POST /api/auth/logout` |

**Canonical API paths**: version history lives under `/api/history/...` and unlinked mentions
under `/api/mentions/...`. Earlier gap-plan notes sketched `/api/note/<path>/history` and
`/api/note/<path>/mentions`; those were never shipped and are superseded by the canonical
paths above (no compatibility aliases are needed).

**Favorites & folder metadata**: favorites live in note frontmatter as `favorite: true`; folder
icons live in `.mica/config.toml` under `[folders]` (tracked by Git, migrated from legacy
`.mica/folder-icons.toml` on read) and follow folder moves/deletes; dismissed health issues live
in `.mica/health-dismissed.toml` and expire when the note content changes.

**Editor writes**: `PATCH /api/note/{*path}` accepts optional `body` (full body replacement,
keeping frontmatter format), `frontmatter`, `toggle_task`, `append` and `expected_hash` for
optimistic concurrency (`409 Conflict` when stale).

**File-operation semantics**: `POST /api/rename` (and `mica rename FROM TO`) moves/renames the
file path and rewrites links; `POST /api/rename-title` (and `mica rename NOTE --title TEXT`)
changes only the frontmatter title and keeps the path. Moves that collide with an existing
file or folder append `-2`, `-3`, ... instead of returning `409`. Deleting a folder moves it
into the trash (`DELETE /api/folders/{*path}`, `mica folder delete`).

## Repository Layout & Development

```text
crates/
  mica-core/   # Pure Rust library: parse, in-memory index, query, edit, trash, attachments, inbox, templates, history
  mica-cli/    # `mica` CLI binary, remote forwarding client, and embedded axum HTTP server
  mica-web/    # React + TypeScript + Tailwind v4 + shadcn/ui SPA (built to dist/ for rust-embed)
docs/
  adr/         # Architecture Decision Records (0001–0009)
  skills/      # Agent skill documentation (mica-cli/SKILL.md)
GLOSSARY.md    # Domain terminology
```

### Checks & Web Dev

```sh
# Rust lint, formatting, file-policy gate, and full test suite
./scripts/check
cargo test --workspace

# Web panel development
cd crates/mica-web
bun install
bun run dev        # proxies /api to http://127.0.0.1:7717
bun run build      # writes dist/, embedded into mica-cli via rust-embed
```

## License

MIT
