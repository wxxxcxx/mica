# Mica CLI skill (for shell agents)

`mica` is the single binary for a Mica vault: a plain folder of Markdown files that is the only
source of truth. It runs one-shot CLI commands (locally or forwarded to a server) and hosts the
embedded web panel plus JSON API via `mica serve`.

- Local mode (default): commands open the vault directory directly (`[DIR]`, default `.`).
- Remote mode: commands are forwarded over HTTP to a running `mica serve` instance.
- `mica --help` and `mica <command> --help` are the authoritative flag reference.

## Output and exit conventions

- `--json` prints pretty-printed JSON on stdout and nothing else on stdout.
- Without `--json`, commands print concise human lines (tabs between columns).
- Failures print one line `mica: <message>` to stderr and leave stdout empty, so `--json` output
  can be piped straight into `jq` or `python3`.
- Exit codes:
  - `0`: success.
  - `1`: generic or internal error (unclassified failures such as local I/O, config, or
    serialization errors).
  - `2`: usage error, including clap errors, post-clap argument/combination validation errors,
    local-only commands in remote mode, invalid/unsupported server URLs, and remote HTTP `400`.
  - `3`: not found (note, folder, template, trash entry, attachment); remote HTTP `404`.
  - `4`: conflict (already exists, CAS hash mismatch, ambiguous rename, trash restore conflict,
    attachment in use); remote HTTP `409`.
  - `5`: authentication failure (remote HTTP `401`/`403`), including a missing or empty
    `MICA_API_TOKEN` in remote mode.
  - `6`: network or service unavailable (DNS/connect/send/read/timeout failures, malformed HTTP
    responses, remote HTTP `500`–`599`).
- Remote HTTP failures surface as `mica: server returned <status>: <body>`; the exit code follows
  the status mapping above (`400` -> 2, `401`/`403` -> 5, `404` -> 3, `409` -> 4, `5xx` -> 6,
  other non-2xx -> 1).
- Malformed CLI usage is rejected by clap with a usage error on stderr before the command runs
  and exits 2.

## Local vs remote mode

Remote target resolution for forwarded commands, highest precedence first: global flag
`mica --server <url> <command>`, then environment variable `MICA_SERVER`, then local direct
access to `[DIR]`.

Remote mode rules:

- `MICA_API_TOKEN` must be set and non-empty, otherwise the command fails with
  `mica: MICA_API_TOKEN environment variable is required in remote mode`. Tokens are read from
  the environment only and sent as `Authorization: Bearer <token>`; never pass tokens in
  command-line arguments (they leak into shell history and `ps`).
- Server URLs must be `http://host[:port][/base]` (default port 80). `https://` is rejected:
  `unsupported server URL (expected http://host:port): ...`.
- Passing a local positional `[DIR]` argument in remote mode is rejected explicitly instead of
  being ignored, to prevent accidentally targeting the wrong vault.
- Forwarded commands: `new`, `edit`, `rename`, `mv`, `folder`, `audit`, `tags`, `search`,
  `backlinks`, `graph`, `trash`, `attachments`, `capture`, `template`, `index`, `reindex`,
  `config`, `inbox`, `mentions`, `history`, `tasks`. `mica search --tag a --tag b` forwards
  all tags (repeated `tag` query parameters).
- Local-only commands: `parse`, `serve`. In remote mode they fail with a clear error; `parse`
  reads an arbitrary local filesystem path and has no remote API.
- `mica reindex` follows the same rule: `--server <url>` > `MICA_SERVER` > local. Without a
  server URL it rebuilds the local vault index directly through the core library; with a remote
  server URL it requires `MICA_API_TOKEN` and calls `POST /api/reindex`.

```sh
export MICA_SERVER=http://127.0.0.1:7717
export MICA_API_TOKEN=secret-token
mica tags --json
mica --server http://127.0.0.1:7717 search "release checklist" --json
```

## Command reference

`[DIR]` is the vault directory (default: current directory). `NOTE_ID` is a vault-relative path
ending in `.md`, for example `Inbox/2025-01-01-thought.md`.

### Read and query

- `mica list [DIR] [--favorite] [--tag <TAG>]... [--sort path|title|updated|created] [--limit N]
  [--json]` — list note summaries; `--favorite` filters to notes with frontmatter
  `favorite: true`.
- `mica activity [--limit N] [DIR] [--json]` — recent created/updated events derived from Git
  history when enabled, otherwise file timestamps (`kind`, `note_id`, `title`, `timestamp`).
- `mica parse <FILE>` — local-only; print parsed `title`, `tags`, `dates`, `links` for one
  Markdown file. No `--json` output.
- `mica index [DIR] [--rebuild]` — local-only; build/sync the in-memory index (`--rebuild` drops
  it first). No `--json`; prints one `index: added=...` summary line.
- `mica audit [DIR] [--json]` — health report (broken/ambiguous links, orphan/isolated notes,
  missing assets, parse diagnostics). Human output starts with `Notes: <N>`.
- `mica search <QUERY> [DIR] [--tag <TAG>]... [--fuzzy] [--limit <N>] [--json]` — BM25
  full-text search; `--fuzzy` switches to fuzzy matching; `--limit` defaults to 20; a query
  starting with `#` runs tag search mode. Locally `--tag` is repeatable (all must match);
  remote mode forwards all tags. When `search.attachments = true`, plain-text attachments
  under `attachments.directory` (default `Assets`) (≤1 MiB each; text formats such as txt/csv/json/log/md; PDF
  extraction is not supported) are also searched and returned with `kind: "attachment"` plus
  `attachment_path` and snippet.
- `mica backlinks <NOTE_ID> [DIR] [--json]` — notes linking to `NOTE_ID`. Local human output is
  `source_id<TAB>source_title`; remote human output is one source path per line.
- `mica tags [DIR] [--json] [--details]` — list tags with distinct-note counts. Human output
  is `tag (count)`. Local JSON is `[{"tag":"rust","count":3}]`; remote JSON is `{"rust":3}`.
  With `--details`, both local and remote JSON return `TagMetadata` entries:
  `{"tag","count","last_used"?,"family_total"}` (`family_total` includes nested child tags).
- `mica graph [DIR] [--global | --center <NOTE_ID> --depth <N>] [--limit <N>]
  [--include-unresolved] [--json]` — local neighborhood (`--center`, `--depth` defaults to 1),
  or `--global` for all notes plus tag nodes and note-to-tag edges. `--limit` defaults to 2000;
  `truncated: true` indicates the node cap was hit. API: `GET /api/graph?scope=global|local`.

### Create, edit, move

- `mica favorite <NOTE_ID> [--off] [DIR] [--json]` — set or clear frontmatter `favorite: true`.
- `mica duplicate <NOTE_ID> [--locale en|zh] [DIR] [--json]` — duplicate a note in the same
  folder with a ` copy` / ` 副本` title suffix, new timestamps, cleared aliases and a `-copy`
  filename (`-copy-2` on collision).
- `mica new [TITLE] [DIR] [--path <NOTE_ID>] [--folder <FOLDER>] [--tag <TAG>]... [--alias
  <ALIAS>]... [--format <yaml|toml|json|none>] [--body <TEXT>] [--date <YYYY-MM-DD>]
  [--cover <PATH|URL>] [--icon <EMOJI|PATH>] [--template <NAME>] [--clipboard <TEXT>]
  [--json]` — create a note (visible alias: `mica create`). `--template` renders the named
  template from the fixed `.mica/templates/` directory; `--clipboard` fills `{{clipboard}}`. The title may be omitted
  when the template supplies `title_format`. Human: `created <id>`.
- `mica edit <NOTE_ID> [DIR] [--set-title <TITLE>] [--add-tag <TAG>]... [--remove-tag <TAG>]...
  [--add-alias <ALIAS>]... [--remove-alias <ALIAS>]... [--set <KEY=VALUE>]... [--unset <KEY>]...
  [--updated <DATE>] [--set-cover <PATH|"">] [--set-icon <ICON|"">] [--toggle-task <INDEX>]
  [--append <TEXT>] [--json]` — patch frontmatter, toggle the zero-based task index and/or
  append body text. At least one edit flag is required. `--set` parses JSON values and falls
  back to strings; empty `--set-cover`/`--set-icon` clears the field. Human: `updated <id>`
  (local output adds `(task <N>: checked|unchecked)` when toggling).
- `mica capture <TEXT> [DIR] [--title <TITLE>] [--tag <TAG>]... [--json]` — create a timestamped
  note in the inbox directory (`inbox.directory`, default `Inbox/`) (collisions get `-2`/`-3` suffixes). Human: `captured <path>`.
- HTTP `PATCH /api/note/{*path}` accepts `frontmatter`, `body` (full body replacement while
  preserving frontmatter), `toggle_task`, `append` and `expected_hash` (`409` on stale hash).
- `mica rename <FROM> <TO> [DIR] [--dry-run] [--json]` — rewrite links and move a note
  atomically. Refuses ambiguous links. Human plan: `plan: <from> -> <to> (<N> link edits)`.
- `mica rename <NOTE_ID> --title <TITLE> [DIR] [--json]` — change only the frontmatter title;
  the file path stays unchanged (corresponds to `POST /api/rename-title`).
- `mica mv <FROM> <TO> [DIR] [--dry-run] [--json]` — move a note (keeps its filename when `TO`
  is a folder or ends with `/`) or a folder, rewriting links in both cases. If the destination
  already exists, a `-2`/`-3`... suffix is appended instead of failing with a conflict.
- `mica folder create <PATH> [DIR] [--json]` — create a folder and missing parents. Human:
  `created folder <path>`.
- `mica folder list [DIR] [--json]` — all folders including empty ones. Human: one path per line
  or `no folders`.
- `mica folder icon <PATH> [EMOJI] [DIR] [--json]` / `mica folder icon <PATH> --clear [DIR] [--json]`
  — set or clear a folder icon (stored in `.mica/config.toml` under `[folders]`, tracked by Git and
  following folder moves; legacy `.mica/folder-icons.toml` migrates on read).
- `mica folder delete <PATH> [DIR] [--json]` — move a folder (and its contents) into the trash;
  JSON is a `TrashDeleteReport` (`entry`, `backlink_count`).

### Templates

Templates are Markdown files under the fixed `.mica/templates/` directory (not
configurable; `templates.directory` in config output is read-only). `.mica/` is always
hidden and never indexed, so template files are excluded from the index, search, graph,
orphan reports and `mica folder list`. The vault root holds only notes plus the visible
`Inbox/` and `Assets/` directories (renameable via `inbox.directory` /
`attachments.directory` in `.mica/config.toml`; renaming only affects future
captures/uploads). Legacy vaults migrate automatically on open: `.mica.toml` →
`.mica/config.toml`, `templates/` → `.mica/templates/`, `inbox/` → `Inbox/`,
`assets/` → `Assets/` (explicitly configured directories are honored; conflicts are
never overwritten).

- `mica template list [DIR] [--json]` — list templates. Human: one name per line or
  `no templates`. JSON: an array of `{"name","path","title_format"?,"description"?,"tags",
  "icon"?,"use_count"}`.
- `mica template show <NAME> [DIR] [--json]` — print raw template content. Human: the template
  content verbatim. JSON: the list fields plus `content` and optional `diagnostics`.
- `mica template new <NAME> [--content <TEXT>] [--description <TEXT>] [DIR] [--json]` — create
  a blank or supplied-content template (defaults to `# {{title}}`).
- `mica template edit <NAME> [--content <TEXT> | --from-file <FILE>] [--description <TEXT>]
  [DIR] [--json]` — replace an existing template's content.
- `mica template copy <FROM> <TO> [DIR] [--json]` — duplicate a template under a new name.
- `mica template save <NOTE_ID> --name <NAME> [DIR] [--json]` — save a note as a template.
  Human: `saved template <name>`.
- `mica template delete <NAME> [DIR] [--json]` — move a template into the vault trash.
- `use_count` increments whenever a note is created from the template and is stored in
  `.mica/template_usage.json`; it is never written into the template Markdown file.

`template` output shapes are identical locally and remotely. Rendering happens when the note is
created, via `mica new --template` or `POST /api/notes`:

- `{{date}}`, `{{time}}`, `{{datetime}}`, `{{weekday}}`, `{{week}}` (ISO week) — rendered with
  the vault `timezone` and `locale` from `.mica/config.toml` (defaults `Asia/Shanghai` and `zh-CN`);
  per-request `--tz`/`--locale` or API `tz_offset_minutes`/`locale` override them
- `{{date:FMT}}` and `{{date:+1d:YYYY/MM/DD}}` (offsets `d`/`w`/`m`/`y`)
- `{{title}}`, `{{filename}}`, `{{folder}}`, `{{clipboard}}` (missing clipboard becomes empty)
- `{{cursor}}` — the first occurrence sets `cursor_offset` (UTF-16 code units); every occurrence is replaced by empty
- Unknown variables are left untouched. A template's `title_format` frontmatter generates the
  title; `tags`/`aliases`/`icon`/`cover` and custom fields are copied, but `created`/`updated`
  and `title_format` are not; the new note gets an ISO 8601 UTC `created`.

### Tags, trash, attachments

- `mica tags rename <FROM> <TO> [DIR] [--dry-run] [--json]`
- `mica tags merge <TARGET> --from <SOURCE> [--from <SOURCE>...] [DIR] [--dry-run] [--json]`
- `mica tags delete <TAG> [DIR] [--dry-run] [--json]`

All three rewrite frontmatter tags and inline `#tag` occurrences across the vault; nested tags
like `rust/async` are supported. `--dry-run` returns a `TagOpPlan` (`op`, `from`, `to`,
`affected_notes`); executing returns a `TagOpReport` (`updated_notes`, `frontmatter_updates`,
`inline_updates`).

- `mica trash list [DIR] [--json]` — soft-deleted entries (`id`, `original_path`, `kind`,
  `deleted_at`, optional `title`), newest first. Human: `trash is empty` or one line per entry.
- `mica trash restore <ID> [DIR] [--json]` — restore an entry to its original path.
- `mica trash purge <ID> [DIR] [--json]` — permanently delete one trash entry.
- `mica trash empty [DIR] [--json]` — permanently delete all trash entries.
- `mica attachments list [DIR] [--json]` — managed attachments (`path`, `size`, `kind`,
  `modified`?, `referenced_by`, `is_orphan`).
- `mica attachments orphans [DIR] [--json]` — only unreferenced attachments.
- `mica attachments upload <FILE>... [DIR] [--json]` — upload one or more files in a single
  multipart request; JSON has the first upload flattened (`path`, `filename`, `size`) plus
  `files` for batches.
- `mica attachments delete <PATH> [--force] [DIR] [--json]` — delete one attachment; without
  `--force` a referenced attachment fails with the referencing notes.
- `mica attachments cleanup-orphans [DIR] [--json]` — delete every orphan attachment; JSON is
  `{"removed":[...],"removed_count":N,"freed_bytes":N}`.

### Config, inbox, mentions, history, tasks

- `mica config get [DIR] [--json]` — show effective config values and provenance
  (`cli|env|file|default`), including `timezone`, `locale`, `search.aliases`, `search.tags`,
  `attachments.directory`, `attachments.paste_image`, `inbox.directory` and the read-only
  `templates.directory` (`.mica/templates`).
- `mica config set <KEY=VALUE>... [DIR] [--json]` — patch vault config (for example
  `timezone=UTC locale=en search.aliases=false attachments.paste_image=false
  inbox.directory=Capture attachments.directory=Media`); legacy `attachments.dir` is still
  accepted on read, `templates.directory` rejects any value other than `.mica/templates`;
  returns the same
  resolved JSON shape as `GET/PUT /api/config`. Env/CLI-overridden fields fail with a conflict
  error; credential keys are rejected.
- `mica inbox list [DIR] [--json]` — inbox items grouped by date (`date`, `items`).
- `mica inbox promote <ID> [--folder <FOLDER>] [--title <TITLE>] [DIR] [--json]` — promote an
  inbox item into the vault and register its timestamp alias.
- `mica inbox archive <NOTE> [DIR] [--json]` / `mica inbox unarchive <NOTE> [DIR] [--json]` —
  move a capture into `<inbox.directory>/archive/` (default `Inbox/archive/`) (keeps timestamp filename) and back; `mica inbox list
  --archived` lists archived items.
- `mica mentions list <NOTE_ID> [DIR] [--json]` — unlinked mentions of a target note
  (`source_id`, `span`, `matched_text`).
- `mica mentions link <NOTE_ID> --source <SOURCE_ID> (--span START:END | --start N --end N)
  [DIR] [--json]` — convert one mention span into a wiki link.
- `mica history status [DIR] [--json]` — git availability/enabled state, dirty files and
  warnings.
- `mica history init [DIR] [--json]` — initialize Git-backed history and create the initial
  commit.
- `mica history list <NOTE_ID> [--limit <N>] [DIR] [--json]` — commits touching one note
  (`--follow` tracks renames).
- `mica history show <NOTE_ID> <REV> [DIR] [--json]` — raw content of a note at one revision.
- `mica history restore <NOTE_ID> <REV> --confirm [DIR] [--json]` — restore an older revision
  (requires `--confirm`; uncommitted changes are auto-committed first).
- Auto-commit is a core post-write hook shared by CLI and serve: writes register
  `.mica/auto-commit.pending`, and the next CLI invocation or serve daemon commits once the
  quiet period (5 minutes by default) has elapsed. CLI one-shot commands never block on the
  quiet period; commit messages use the vault time zone. External edits are picked up by the
  serve watcher into the same pending queue.
- `history.remote` accepts only `https`/`http`/`ssh`/`git`/`git+ssh`/`ssh+git` URLs,
  scp-like `[user@]host:path`, plain remote names, or local paths (option-like values,
  `scheme::` transport helpers such as `ext::`, unsupported schemes, protocol-relative values,
  and whitespace/control characters are rejected).
- Auto-push trust gate: if `history.auto_push` or `history.remote` comes from `.mica/config.toml`,
  mica does not push unless the deployment environment confirms with
  `MICA_HISTORY_AUTO_PUSH=1` (`true` also works; `false`/`0` disables pushing). Without
  confirmation Mica only commits locally and reports the reason in `push_error`/history status;
  `GET /api/config` keeps the requested `history.auto_push` value and source and exposes
  `auto_push_blocked_reason` when blocked. Env/CLI-sourced push settings work directly.
- Git subprocesses run without inherited `MICA_*` environment variables (so hooks and helpers
  cannot read `MICA_PASSWORD`/`MICA_API_TOKEN`), disable repository hooks via
  `core.hooksPath=/dev/null`, disable `core.fsmonitor`, deny `ext::` transports, and place
  `history.remote` after `--` when pushing.
- `mica tasks list [--checked <true|false>] [--tag <TAG>] [--note <NOTE_ID>] [DIR] [--json]`
  — vault-wide task items (`note_id`, `note_title`, `checked`, `text`, `span`).
- `mica tasks toggle <NOTE_ID> <INDEX> [--checked <true|false>] [DIR] [--json]` — toggle or set
  one task checkbox; JSON is `{"note_id","index","checked"}`.
- `mica audit repair <ISSUE_ID> --action <ACTION> [--expected-hash <HASH>] [DIR] [--json]` —
  repair one audit issue by stable id (`broken:...`, `ambiguous:...`, `missing:...`,
  `orphan:...`). Actions: broken link `remove-link`/`create-note`, ambiguous `full-path`,
  missing asset `remove-reference`, orphan `dismiss`. The issue is revalidated before writing.

### Server

- `mica serve [DIR] [--root <DIR>|-r <DIR>] [--port <PORT>|-p <PORT>] [--host <IP>]
  [--reindex-interval <SECS>] [--auto-commit-debounce <SECS>] [--api-token <TOKEN>]
  [--auth-username <NAME>] [--auth-nickname <NAME>] [--auth-password <PASSWORD>]` — always
  local. `--root` overrides positional `DIR`; `--port` defaults to 7717; `--host` defaults to
  `127.0.0.1`; `--reindex-interval` defaults to 0 (disabled); `--auto-commit-debounce` defaults
  to 300 (0 disables). Prints `Mica serving <root> at http://<bound>`.
- `mica reindex [DIR] [--server <URL>] [--json]` — rebuild the local vault index when no server
  URL is given, or trigger `POST /api/reindex` on a running server when `--server <URL>` or
  `MICA_SERVER` is set (precedence: `--server` > `MICA_SERVER` > local). Remote reindex requires
  `MICA_API_TOKEN`; passing DIR together with a remote server is rejected.

## `mica serve`: binding and auth

- `--host <IP>` accepts an IP address (`127.0.0.1`, `::1`, `0.0.0.0`, ...). Binding a
  non-loopback address without an API token refuses to start: `mica: refusing to bind
  non-loopback address without API token (set MICA_API_TOKEN or --api-token)`.
- Credentials resolve in this order, first non-blank value wins:
  1. CLI flags: `--auth-username`, `--auth-nickname`, `--auth-password`, `--api-token`
  2. Environment: `MICA_USERNAME`, `MICA_NICKNAME`, `MICA_PASSWORD`, `MICA_API_TOKEN`
  3. Legacy aliases: `MICA_AUTH_USERNAME`, `MICA_AUTH_NICKNAME`, `MICA_AUTH_PASSWORD`
- Credentials never live on disk (not in `.mica/config.toml`, and legacy `<vault>/.mica/auth.toml` is
  ignored with a startup warning and must be deleted manually). `.mica/config.toml` stays vault config
  (`timezone`, `locale`, `frontmatter_format`, `ignore`, `search.*` including
  `search.attachments`, `naming.template`, `attachments.directory`, `inbox.directory`, `history.remote`,
  `history.auto_push`, `history.auto_commit`, `[folders]`) and `GET /api/config` never returns
  secrets. File-sourced auto-push requires `MICA_HISTORY_AUTO_PUSH=1` deployment confirmation
  (otherwise only local commits happen and `auto_push_blocked_reason` explains why). Prefer
  `MICA_API_TOKEN` / `MICA_USERNAME` / `MICA_NICKNAME` / `MICA_PASSWORD` (or the legacy
  `MICA_AUTH_*` aliases) over CLI flags when launching the server so secrets do not land in
  shell history or the process list.
- Host and Origin checks run on every request: Host must be `127.0.0.1`, `localhost`, `[::1]`,
  the serve bind address, or an entry in `MICA_ALLOWED_HOSTS` (comma-separated; also
  `--allowed-hosts`), otherwise `403`. Write methods (`POST`/`PUT`/`PATCH`/`DELETE`) reject an
  `Origin` whose host is not in the same allowlist with `403`; a missing Origin is allowed.
- Reverse proxy / tunnel exposure (reverse proxy, Tailscale Serve, cloudflared) requires
  credentials (`MICA_API_TOKEN`, or `MICA_USERNAME` + `MICA_PASSWORD`). With auth disabled, any
  `/api/*` (and static panel) request carrying `X-Forwarded-For`, `X-Forwarded-Proto`, or
  `Forwarded` is rejected with `403`, and a non-loopback host in `MICA_ALLOWED_HOSTS` /
  `--allowed-hosts` makes `mica serve` refuse to start. `MICA_TRUST_PROXY=true` (or `1`)
  overrides both refusals and must be enabled only when the proxy layer itself authenticates
  requests; forwarding headers are never accepted as credentials. Direct loopback access without
  forwarding headers keeps working without auth.
- Auth is enabled when a token or a complete username+password login is configured
  (username/nickname alone do not enable it; a password without username is ignored with a
  startup warning). With no token or password, `mica serve` warns that auth is disabled. When
  enabled:
  - `Authorization: Bearer <token>` authenticates API and CLI clients (scheme is
    case-insensitive).
  - `POST /api/auth/login` with JSON `{"username":"...","password":"..."}` (exact keys) sets an
    `HttpOnly; SameSite=Lax; Path=/; Max-Age=604800` `mica_session` cookie (`Secure` when
    `X-Forwarded-Proto: https`) and returns
    `{"auth_enabled":true,"authenticated":true,"username":...,"nickname":...}`. Wrong
    credentials return `401 invalid credentials`; with no username/password configured it
    returns `400 login is not configured`. Five consecutive failures lock that source IP for
    5 minutes (`429`); a successful login resets the counter.
  - `GET /api/auth/me` returns
    `{"auth_enabled":...,"authenticated":...,"username":...,"nickname":...}` and is always
    reachable without credentials; unauthenticated responses omit `username`/`nickname`.
  - `POST /api/auth/logout` invalidates the session referenced by the `mica_session` cookie and
    clears it (`Max-Age=0`), returning `200` with an empty body.
  - Every other `/api/*` request without a valid Bearer token or session cookie returns
    `401 unauthorized`. Static web-panel assets (non-`/api/` paths) stay reachable.
- Sessions live in memory: they use CSPRNG ids, expire after 7 days, and are capped at 32
  entries (oldest evicted). Restarting `mica serve` invalidates panel sessions; API tokens keep
  working.
- Remote CLI over plaintext HTTP to a non-loopback, non-Tailscale (`100.64.0.0/10`) host prints
  a stderr warning that the API token is sent unencrypted.

## Typical agent workflows

Export `MICA_SERVER` and `MICA_API_TOKEN` once when targeting a running server; omit them and
pass `[DIR]` for local mode.

Read workflows (search, then read the note and its backlinks):

```sh
# Local: Markdown files are the source of truth
mica search "release checklist" ./notes --json | jq -r '.[].note.id'
cat ./notes/projects/roadmap.md
mica backlinks projects/roadmap.md ./notes --json | jq -r '.[].source_id'

# Remote: search and backlinks through the CLI, full note through the JSON API
mica search "release checklist" --json | jq -r '.[].path'
mica search "#rust" --limit 10 --json    # tag search mode when the query starts with #
mica search "checklist" --fuzzy --json
mica backlinks projects/roadmap.md --json | jq -r '.[]'
curl -s -H "Authorization: Bearer $MICA_API_TOKEN" \
  "$MICA_SERVER/api/note/projects/roadmap.md" | jq '{title, tags, content, backlinks}'
```

Write workflows (create, edit tags, capture, rename/move; dry-run first for moves):

```sh
mica new "Release checklist" ./notes --folder projects \
  --tag rust --tag release --body "Steps for the next release." --json
mica edit projects/release-checklist.md ./notes --add-tag rust --remove-tag draft --json
mica capture "Quick thought about search ranking" ./notes --tag inbox --json

mica tags rename old new ./notes --dry-run --json   # then repeat without --dry-run
mica tags merge archive --from old --from old2 ./notes --dry-run --json
mica tags delete old ./notes --dry-run --json

mica rename Inbox/todo.md archive/todo.md ./notes --dry-run --json
mica mv Inbox/todo.md archive/ ./notes --dry-run --json  # existing folder or trailing / keeps filename
mica mv projects docs/projects ./notes --dry-run --json  # folder move rewrites links

mica template list ./notes --json
mica template new meeting --content "# {{title}}\n" --description "Meeting notes" ./notes --json
mica template edit meeting --content "# Updated {{title}}\n" ./notes --json
mica template copy meeting meeting-copy ./notes --json
mica new "Daily" ./notes --template daily --clipboard "pasted text" --json
mica template save projects/release-checklist.md --name release ./notes --json

mica inbox list ./notes --json
mica inbox promote <id> --folder projects ./notes --json
mica mentions list projects/roadmap.md ./notes --json
mica tasks list ./notes --json
mica config get ./notes --json
mica history status ./notes --json
```

Inspect `ambiguous_blockers` in the dry-run plan before executing; ambiguous links abort the
real operation (exit 4 locally, HTTP 409 remotely). File moves that hit an existing destination
append `-2`/`-3`... automatically; use `mica rename NOTE --title "..."` when only the frontmatter
title should change. The canonical HTTP paths are `/api/history/...` and `/api/mentions/...`
(the older `/api/note/<path>/history|mentions` sketch was never shipped).

Server workflows (reindex, health audit):

```sh
mica reindex ./vault --json                        # local rebuild
mica reindex --server http://127.0.0.1:7718 --json
MICA_SERVER=http://127.0.0.1:7717 MICA_API_TOKEN=secret mica reindex --json
mica audit ./notes --json | jq '.summary'
mica audit ./notes --json | jq '.broken_links[] | {source_id, raw_target}'
```

## JSON parsing tips for shell agents

- Always pass `--json` and parse stdout with `jq` or `python3`; never scrape human output.
- Check the exit status first: failures exit with category code `1`–`6` (see Output and exit
  conventions) and `mica: ...` on stderr with empty stdout.
- Note ids are vault-relative paths ending in `.md` (`Inbox/2025-01-01-thought.md`). They are
  the `NOTE_ID` / `FROM` / `TO` arguments and the `path` / `id` / `source_id` / `backlinks`
  values in JSON.
- Local and remote `--json` shapes differ for a few commands:

| Command | Local `--json` | Remote `--json` |
| --- | --- | --- |
| `tags` | `[{"tag":"rust","count":3}]` | `{"rust":3}` (object map from `GET /api/tags`) |
| `new` | note summary with `id` (`id`, `frontmatter_format`, `extra`, ...) | note summary with `path` (`path`, `dates`, `links`, ...) |
| `edit` | note summary with `id` | note detail (`path`, `content`, `backlinks`, `outgoing_links`, `headings`, `tasks`) |
| `search` | `[{"note":{...},"score":N,"snippet":...}]` (fuzzy: `[{"note":...,"score":N}]`) | `[{"path":...,"title":...,"tags":[...],"score":N,"snippet":...}]` |
| `backlinks` | `[{"source_id":...,"source_title":...,"raw_target":...,"span":...}]` | `["source.md", ...]` (note detail `backlinks`) |

  `rename`, `mv`, `folder`, `audit`, `tags rename|merge|delete`, `tags --details`, `trash`,
  `attachments`, `capture`, `template`, `graph`, `reindex`, `config`, `inbox`, `mentions`,
  `history` and `tasks` return the same shapes locally and remotely.
- Portable snippets:

```sh
# Tag names (local array vs remote object map)
mica tags --json | jq -r 'if type == "object" then keys[] else .[].tag end'

# Note ids from search (local .note.id vs remote .path)
mica search "roadmap" --json | jq -r '.[] | (.path // .note.id)'

# Created note id (local .id vs remote .path)
mica new "Title" ./notes --json | jq -r '.path // .id'

# Same tag extraction with python3
mica tags --json | python3 -c 'import json,sys; d=json.load(sys.stdin); print("\n".join(d if isinstance(d, dict) else [t["tag"] for t in d]))'
```
