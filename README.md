# Mica

A local-first Markdown knowledge base: thin layers of notes, peeled apart and linked together.

## Layout

- `crates/mica-core` — Rust library: parses Markdown into metadata (frontmatter, tags, dates, `[[links]]`), builds the in-memory graph and BM25 search index, and maintains the live vault used by the server
- `crates/mica-cli` — `mica` CLI + embedded axum web server
- `crates/mica-web` — React + TypeScript + Tailwind + shadcn/ui panel (Vite build, embedded into the binary via `rust-embed`)
- `docs/skills/mica-cli/SKILL.md` — practical `mica` CLI manual for shell agents (command flags, JSON shapes, remote mode, serve auth)

## Architecture

- Markdown files are the single source of truth. The index is derived purely in memory: no database and no on-disk index or cache files are written to the vault.
- CLI mode builds the index on each invocation: a Rayon-parallel scan/parse of the vault feeds an in-RAM `tantivy` BM25 index (title boosted, filename excluded). The tokenizer is configurable in `.mica.toml` under `search.tokenizer` (`cjk_bigram` default, `trigram`, `unicode61`).
- Daemon mode (`mica serve`) builds the full index on startup, then keeps it current incrementally from debounced `notify` events. The watcher is strictly read-only for Notes and links: external edits only update in-memory state (references that no longer resolve become broken), while automatic link rewriting happens only through explicit `mica rename` / `POST /api/rename`. Version-history auto-commit (below) is a separate debounced task that writes only `.git/` and the managed `.gitignore` block, never Note content.
- Rebuilds are atomic and non-blocking for readers: a fresh index is built off-lock, buffered watch events are replayed onto it, and the live pointer is swapped. Watcher errors/overflows and large batches (50+ markdown files) no longer rebuild automatically; they mark the index as needing a rebuild (`needs_rebuild` in `GET /api/index`).
- Full rebuilds are requested manually with `POST /api/reindex`, the Web panel's Reindex button, or `mica reindex`, which also clears `needs_rebuild`. Optional periodic rebuilds use `mica serve --reindex-interval <secs>` (default `0` disables periodic rebuilds).
- Version history reuses the system `git` binary (no embedded git library): `mica serve` silently auto-commits pending vault changes after 5 minutes of quiescence (`--auto-commit-debounce <secs>`, default `300`, `0` disables) as `mica <mica@localhost>`, skipping merges/rebases in progress. Configure `[history]` in `.mica.toml` (`remote`, `auto_push`, both overridable via `MICA_HISTORY_REMOTE` and `MICA_HISTORY_AUTO_PUSH`); `.gitignore` keeps a managed block for `.mica/` and `attachments.dir`. Pushing is opt-in (`auto_push` defaults to `false`) and only targets the configured remote; CLI one-shot commands never auto-commit.
- Templates are plain Markdown files under `[templates] dir` in `.mica.toml` (default `templates`, overridable via `MICA_TEMPLATES_DIR`). Template files are excluded from the index, search, graph and orphan reports, while the folder itself still shows up in folder listings. `mica new --template <NAME>` (and `POST /api/notes` with `template`) renders `{{date}}`, `{{time}}`, `{{title}}`, `{{cursor}}` and friends; unknown variables are left as-is.

## Usage

```sh
cargo test

# CLI
cargo run -p mica-cli -- parse note.md
cargo run -p mica-cli -- tags ./notes                      # tag counts from the in-memory index
cargo run -p mica-cli -- tags rename old new ./notes       # vault-wide tag rename (--dry-run, --json)
cargo run -p mica-cli -- tags merge new --from old --from old2 ./notes  # merge tags (--dry-run, --json)
cargo run -p mica-cli -- tags delete old ./notes           # delete a tag everywhere (--dry-run, --json)
cargo run -p mica-cli -- index ./notes                     # build/sync the in-memory index (add --rebuild)
cargo run -p mica-cli -- audit ./notes                     # health report (add --json for JSON)
cargo run -p mica-cli -- search "query" ./notes            # BM25 search (add --fuzzy, --tag, --limit, --json)
cargo run -p mica-cli -- search "#rust" ./notes            # tag search mode (exact, child and prefix matches)
cargo run -p mica-cli -- backlinks note.md ./notes         # notes linking to note.md (add --json)
cargo run -p mica-cli -- graph ./notes                     # vault graph (add --center, --depth, --include-unresolved, --json)

# Write commands (format-preserving, atomic, memory-index-synced)
cargo run -p mica-cli -- new "My Note" ./notes             # create, alias: create (--path, --folder, --tag, --alias, --format, --body, --date, --cover, --icon, --template, --clipboard, --json)
cargo run -p mica-cli -- new "Daily" ./notes --template daily --clipboard "pasted text"  # render a template
cargo run -p mica-cli -- capture "Quick thought" ./notes   # capture into inbox/ (--title, --tag, --json)
cargo run -p mica-cli -- template list ./notes             # list template names (--json)
cargo run -p mica-cli -- template show daily ./notes       # print raw template content (--json)
cargo run -p mica-cli -- template save inbox/note.md --name daily ./notes  # save a note as a template (--json)
cargo run -p mica-cli -- edit note.md ./notes --add-tag rust --set-cover cover.png --set-icon 🚀 --toggle-task 0 --append "More"
cargo run -p mica-cli -- rename old.md new.md ./notes --dry-run  # preview link rewrites (--json)
cargo run -p mica-cli -- rename old.md new.md ./notes    # rewrite links and move atomically (--json)
cargo run -p mica-cli -- mv inbox/todo.md archive ./notes --dry-run  # move a note or folder, preview rewrites (--json)
cargo run -p mica-cli -- mv projects docs/projects ./notes  # move/rename a folder and rewrite links (--json)
cargo run -p mica-cli -- folder create notes/daily ./notes  # create a folder (--json)
cargo run -p mica-cli -- folder list ./notes              # list folders including empty ones (--json)
cargo run -p mica-cli -- trash list ./notes                # list soft-deleted entries (--json)
cargo run -p mica-cli -- trash restore <id> ./notes        # restore entry to original path (--json)
cargo run -p mica-cli -- trash empty ./notes               # permanently delete all entries (--json)
cargo run -p mica-cli -- attachments list ./notes          # list managed attachments (--json)
cargo run -p mica-cli -- attachments orphans ./notes       # list unreferenced attachments (--json)

# Web panel (serves the embedded UI + JSON API on 127.0.0.1:7717 by default)
cargo run -p mica-cli -- serve --root ./notes
cargo run -p mica-cli -- serve ./notes --port 7717
MICA_API_TOKEN=secret cargo run -p mica-cli -- serve ./notes --host 0.0.0.0  # non-loopback requires an API token (prefer env over --api-token)
cargo run -p mica-cli -- serve ./notes --auth-username me --auth-password secret  # enables panel login
cargo run -p mica-cli -- serve ./notes --reindex-interval 1800  # periodic full rebuild in seconds; 0 disables
cargo run -p mica-cli -- serve ./notes --auto-commit-debounce 300  # silent git auto-commit after N quiet seconds; 0 disables

# Trigger a full rebuild on a running server (--server defaults to http://127.0.0.1:7717)
cargo run -p mica-cli -- reindex --json
cargo run -p mica-cli -- reindex --server http://127.0.0.1:7717 --json

# Remote mode: forward commands to a running server (requires MICA_API_TOKEN; never pass tokens in argv)
MICA_SERVER=http://127.0.0.1:7717 MICA_API_TOKEN=secret cargo run -p mica-cli -- tags --json
MICA_SERVER=http://127.0.0.1:7717 MICA_API_TOKEN=secret cargo run -p mica-cli -- search "query" --json
```

`serve` builds the in-memory index on startup and watches the vault: new or edited
notes are incrementally updated, and `.mica.toml` changes reload config, tokenizer
and watcher. Write endpoints update files atomically and sync the in-memory index
before responding. No index state is persisted in the vault; stopping the process
discards the index and the next start rebuilds from Markdown.

## Remote mode

Any vault command can target a running `mica serve` instance instead of opening a local vault.

- Target resolution: global `--server <url>` flag > `MICA_SERVER` environment variable > local direct access to the vault directory argument.
- Remote mode requires a non-empty `MICA_API_TOKEN` environment variable; tokens are never passed in command-line arguments, and the CLI sends `Authorization: Bearer <token>` on every request.
- Server URLs must be `http://host[:port][/base]` (default port 80); `https://` is rejected.
- Forwarded commands: `new`, `edit`, `rename`, `mv`, `folder`, `audit`, `tags`, `search`, `backlinks`, `graph`, `trash`, `attachments`, `capture`, `template`, `reindex`.
- Local-only commands: `parse`, `index`, `serve`. In remote mode all three fail with `command is only available in local mode`.
- The positional vault directory argument is ignored in remote mode; the server's vault root is used.
- `mica reindex` defaults to `http://127.0.0.1:7717` (`--server <url>` or `MICA_SERVER` overrides). The CLI does not require `MICA_API_TOKEN` for `reindex`, but attaches the Bearer header when `MICA_API_TOKEN` is set (needed when the server has auth enabled).
- Remote `--json` output mirrors the server API DTOs and differs from local output for a few commands: `tags --json` returns an object map remotely vs `[{tag,count}]` locally, and `new --json` returns a summary with `path` remotely vs `id` locally. `docs/skills/mica-cli/SKILL.md` has the full shape table.

## Serve auth and binding

`mica serve` binds `127.0.0.1:7717` by default (`--host` takes an IP address, `--port` defaults to 7717). Binding a non-loopback address such as `0.0.0.0` refuses to start unless an API token is configured.

- Credentials resolve in order CLI flags (`--auth-username`, `--auth-nickname`, `--auth-password`, `--api-token`) > environment variables (`MICA_AUTH_USERNAME`, `MICA_AUTH_NICKNAME`, `MICA_AUTH_PASSWORD`, `MICA_API_TOKEN`) > `<vault>/.mica/auth.toml` `[auth]` table (`username`, `nickname`, `password`, `token`).
- `[auth]` credentials never live in `.mica.toml`; `.mica.toml` stays vault config and `GET /api/config` never returns secrets.
- Auth is enabled when a token or a password is configured. When enabled, every `/api/*` endpoint except the auth endpoints requires `Authorization: Bearer <token>` or a valid `mica_session` session cookie, otherwise it returns `401 unauthorized`; static web-panel assets stay reachable.
- `POST /api/auth/login` (JSON `{username, password}`) sets an `HttpOnly` `mica_session` cookie (`SameSite=Lax; Path=/`) and returns `{auth_enabled, authenticated, username, nickname}`; wrong credentials return `401`, and a token-only setup (no password) returns `400 login is not configured`.
- `GET /api/auth/me` reports `{auth_enabled, authenticated, username, nickname}`; `POST /api/auth/logout` invalidates the session cookie (`Max-Age=0`).
- Sessions live in memory: restarting the server invalidates panel sessions, while API tokens keep working.

## API

All `/api/*` endpoints except the `/api/auth/*` routes require `Authorization: Bearer <token>` or a valid `mica_session` cookie when auth is enabled (see Serve auth and binding).

| Endpoint | Query parameters | Description |
| --- | --- | --- |
| `GET /api/auth/me` | — | Current auth state: `auth_enabled`, `authenticated`, `username`, `nickname` |
| `POST /api/auth/login` | — | JSON `{username, password}`; sets an `HttpOnly` `mica_session` cookie and returns `{auth_enabled, authenticated, username, nickname}`; `401` on invalid credentials, `400` when login is not configured |
| `POST /api/auth/logout` | — | Invalidate the current `mica_session` session and clear the cookie (`Max-Age=0`); empty body |
| `GET /api/notes` | `tag`, `path_prefix`, `sort` (`path`\|`title`\|`updated`\|`created`), `limit`, `offset` | List notes with metadata |
| `GET /api/note/<path>` | — | One note: content, tags, dates, links, resolved backlinks, outgoing links, headings, tasks |
| `GET /api/search` | `q`, `mode` (`fts`\|`fuzzy`\|`tag`, default `fts`), `tag`, `limit` (default 20) | BM25 full-text (`fts`), fuzzy search, or tag search (`mode=tag` or `q` starting with `#`) |
| `GET /api/tags` | — | Tag counts from the in-memory index |
| `POST /api/tags/rename` | — | JSON `{from, to, dry_run?}`; rewrites frontmatter and inline `#tag` across the vault; returns a `TagOpPlan` when `dry_run: true` or a `TagOpReport` |
| `POST /api/tags/merge` | — | JSON `{sources, target, dry_run?}`; merges source tags into the target tag; returns a `TagOpPlan` or `TagOpReport` |
| `DELETE /api/tags/<tag>` | `dry_run` | Delete a tag everywhere (nested tags like `rust/async` supported); returns a `TagOpPlan` when `dry_run=true` or a `TagOpReport` |
| `GET /api/mentions/<path>` | — | Unlinked plain-text mentions of a note across the vault (`source_id`, `source_title`, `target_id`, `matched_text`, `span`, `snippet`); `404` if missing |
| `POST /api/mentions/link/<path>` | — | JSON `{source_id, span}`; converts one unlinked mention in `source_id` into a wiki link to `<path>` and returns `LinkMentionReport`; `404` if a note is missing, `400` on a stale/invalid span |
| `GET /api/graph` | `center`, `depth`, `include_unresolved` | Link graph (full vault or local neighborhood) |
| `GET /api/audit` | — | Vault health report (broken/ambiguous links, orphans, missing assets) |
| `GET /api/index` | — | Live index status (`note_count`, `last_rebuilt_at`, `last_rebuild_duration_ms`, `rebuilding`, `needs_rebuild`) |
| `POST /api/notes` | — | Create a note from JSON (`title`, optional `path`, `folder`, `tags`, `aliases`, `format`, `body`, `date`, `cover`, `icon`, `template`, `clipboard`, `locale` (`en`\|`zh`), `tz_offset_minutes`); returns the note summary fields plus optional `cursor_offset`; `201 Created`, `409` if it already exists, `400` for invalid `.md` path or format |
| `PATCH /api/note/<path>` | — | Patch frontmatter, toggle a task (`toggle_task: {index, checked?}`) and/or `append` body text; returns the updated detail; `400` on empty/malformed/out-of-range requests, `404` if missing |
| `DELETE /api/note/<path>` | — | Soft-delete a note into `.mica/trash/<id>/` without rewriting backlinks; returns `TrashDeleteReport` (`entry`, `backlink_count`); `404` if missing |
| `GET /api/trash` | — | List trash entries (`id`, `original_path`, `kind`, `deleted_at`, optional `title`), newest first |
| `POST /api/trash/<id>/restore` | — | Restore a trashed note or folder to its original path; returns `TrashRestoreReport`; `404` if missing, `409 Conflict` if the destination exists |
| `DELETE /api/trash/<id>` | — | Permanently delete one trash entry and return its metadata; `404` if missing |
| `POST /api/trash/empty` | — | Permanently delete all trash entries and return `TrashEmptyReport` (`removed_count`) |
| `POST /api/rename` | — | JSON `{from, to, dry_run?}`; note ids (`.md`) return a `RenamePlan` when `dry_run: true` (no disk changes) or a `RenameReport`; existing folder paths return a `MovePlan`/`MoveReport` for folder rename with link rewriting; `409 Conflict` on ambiguous links or existing target |
| `GET /api/folders` | — | List all vault folders (including empty ones) sorted lexicographically |
| `POST /api/folders` | — | JSON `{path}` (`deny_unknown_fields`); creates the folder and any missing parents; `201 Created` with `FolderReport` (`path`), `409` if it exists, `400` for unsafe/hidden/ignored paths |
| `POST /api/move` | — | JSON `{from, to, dry_run?}`; moves a note (auto-keeps the filename when `to` is an existing folder or ends with `/`) or a folder and rewrites links; returns a `MovePlan` when `dry_run: true` or a `MoveReport`; `409` on ambiguous links or existing target, `400` on self-nesting/unsafe paths |
| `POST /api/inbox` | — | Capture a note into `inbox/` from JSON (`text`, optional `title`, `tags`); timestamped filename with `-2`/`-3` collision suffixes; `201 Created` with `InboxItem`, `400` on empty text |
| `GET /api/inbox` | — | List inbox notes grouped by date (`InboxDateGroup`), newest first |
| `POST /api/inbox/<id>/promote` | — | Move an inbox note out of `inbox/` (optional JSON `{folder, title}`; empty body allowed), keeping the timestamp filename, registering it as an alias and rewriting links; returns `InboxPromoteReport`; `404` if missing, `409` on existing target, `400` on invalid inbox/folder |
| `POST /api/reindex` | — | Rebuild the in-memory index atomically from Markdown and return a `SyncReport` (`added`, `updated`, `unchanged`, `removed`, `rebuilt`, `links_recomputed`, `duration_ms`) |
| `GET /api/templates` | — | List templates under `templates.dir` as an array of `{name, path, title_format?, tags, icon?}` |
| `GET /api/templates/<name>` | — | One template: the list fields plus `content`; `404` if missing |
| `POST /api/templates` | — | JSON `{from_note, name}` (`deny_unknown_fields`); saves a note as a template and returns `201 Created` with `{name, path, title_format?, tags, icon?}`; `409` if it exists, `400` on invalid input |
| `GET /api/config` | — | Effective vault config (`frontmatter_format`, `ignore`, `search.tokenizer`, `naming.template`, `attachments.dir`, `templates.dir`, `history.remote`, `history.auto_push`) with per-field `value`, `source` (`cli`\|`env`\|`file`\|`default`) and optional `env_var` |
| `PUT /api/config` | — | Partial config patch (including `templates.dir`); persists only non-default keys to `.mica.toml` and reloads the live vault; `400` on unknown/invalid fields, `409` when a field is overridden by env or CLI |
| `POST /api/attachments` | — | Upload a `multipart/form-data` file into `attachments.dir`; preserves the original name, adds `-2`/`-3` suffixes on collisions, generates timestamped names for unnamed pastes; returns `201 Created` with `AttachmentUploadReport` (`path`, `filename`, `size`) |
| `GET /api/attachments` | `orphans` | List managed attachments with `path`, `size`, `referenced_by` and `is_orphan`; `?orphans=true` returns only unreferenced files |
| `GET /api/asset/<path>` | — | Serve raw bytes of a vault file with a guessed `Content-Type`; `400` on traversal or hidden paths, `404` if missing |
| `DELETE /api/attachments/<path>` | `force` | Delete an attachment inside `attachments.dir`; returns `409 Conflict` with JSON `AttachmentInUseError` (`path`, `referenced_by`, `message`) when still referenced unless `?force=true` |
| `GET /api/history/status` | — | Version history status (`enabled`, `git_available`, `dirty_files`, optional `in_progress_op`, `last_auto_commit_at`, `last_push_error`) |
| `POST /api/history/init` | — | Manually initialize git history in the vault (adds the managed `.gitignore` block and an initial commit); `201 Created` with `HistoryStatus`, `400` if already enabled |
| `GET /api/history/note/<path>` | `limit` (default 50) | Commits touching one note (`rev`, `short_rev`, author name/email, timestamp, message), newest first; `400` when history is disabled |
| `GET /api/history/rev/<rev>/<path>` | — | Note content at a revision (`path`, `rev`, `content`); `400` on an invalid rev, `404` if the revision lacks the note |
| `POST /api/history/restore/<rev>/<path>` | — | Restore a note to an older revision and refresh the index; requires JSON `{"confirm": true}` (`400` without it) and returns `HistoryRestoreReport` |

## Web dev

```sh
cd crates/mica-web
bun install
bun run dev        # proxies /api to http://127.0.0.1:7717
bun run build      # writes dist/, which rust-embed compiles into the binary
```
