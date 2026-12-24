# M3 Spec: `mica-core` Query Engine & Consumer Alignment

- **Milestone**: M3 (`M1 Parse & Model` -> `M2 Index & Audit` -> **`M3 Query & Consumer Alignment`** -> `M4 Safe Write & Refactor` -> `M5 Ecosystem`)
- **Baseline**: `main` @ `ba4bd4f` (M2 closed, 94 workspace tests green, `./scripts/check` green)
- **Status**: Approved for implementation

---

## 1. Goals & Non-Goals

### Goals
1. Add a composable, SQLite-backed query module (`mica_core::query`) over `VaultIndex` and `VaultStore`:
   - Structured note listing & filtering (`NoteFilter`: tags ALL/ANY/NONE, path prefix, frontmatter predicates, task status, date ranges, sorting, pagination).
   - Full-text search (`search_notes`) combining FTS5 `bm25` ranking with `NoteFilter` and clean UTF-8 excerpts (avoiding `CjkBigram` space-separated bigram artifacts).
   - Fuzzy finder (`fuzzy_find`) backed by `nucleo-matcher` over note `id`, `title`, and `aliases`.
   - Tag aggregation (`list_tags`), outgoing/backlink queries (`outgoing_links`, `backlinks`), task queries (`list_tasks`), and full/local-neighborhood graph export (`export_graph`).
2. Refactor `mica-cli` onto `clap` (`derive`), add `search`, `backlinks`, and `graph` subcommands, and migrate `tags` off ad-hoc filesystem scanning (`collect_notes`) onto `VaultIndex`.
3. Refactor `mica serve` to remove `collect_notes` completely:
   - Back all HTTP routes (`/api/notes`, `/api/note/{*path}`, `/api/tags`, `/api/graph`, plus new `/api/search` and `/api/audit`) with `VaultIndex` + `mica_core::query`.
   - Wire `VaultWatcher` in `serve` so on-disk edits trigger incremental `VaultIndex::sync` (and config reload on `ConfigChanged`).
4. Align `mica-web` (`App.tsx`) to consume server-side `/api/search` and `/api/tags` instead of client-side title-only filtering and client-side tag counting, while preserving the existing lightweight Vite SPA architecture.

### Non-Goals (Out of Scope)
- **M4**: Note creation, frontmatter/body editing, Span-based format-preserving write-back, safe rename/move with link rewriting.
- **M5**: LSP server, MCP server, plugin hooks, multi-vault workspace.
- Complex graph visualization libraries or multi-page routing in `mica-web`.
- Changing `.mica/index.db` schema version unless strictly additive (M2 `schema_version = "1"` tables already store all fields needed for M3).

---

## 2. Architecture & Design Decisions

### 2.1 Reference & Mature Dependencies
- Follow IWE (`iwe-org/iwe`, `liwe`) separation of concerns: keep `parse` / `resolve` zero-IO; keep `query` read-only over `&VaultIndex` (and `&VaultStore` only when raw Markdown body or excerpts are requested).
- Add mature crates instead of hand-rolling:
  - `mica-core`: `nucleo-matcher = "0.3"` for fuzzy matching.
  - `mica-cli`: `clap = { version = "4", features = ["derive"] }` for CLI argument parsing.

### 2.2 Clean Snippet Extraction (CJK-Safe)
- In `TokenizerKind::CjkBigram`, `notes_fts.body` contains space-separated bigrams (e.g. `"知识 识图 图谱"`). Calling SQLite `snippet(notes_fts, ...)` directly would expose bigram artifacts to end users.
- Decision: extract snippets uniformly from the raw Markdown body (via `VaultStore::read_note` + `extract_frontmatter`) around the first case-insensitive match of any query token, sliced on UTF-8 character boundaries (never byte-slicing mid-char). When searching without a `&VaultStore`, `snippet` is `None`.

### 2.3 SQLite Concurrency in `mica serve`
- `rusqlite::Connection` is `!Sync`.
- `AppState` holds `store: Arc<VaultStore>` (or `RwLock<VaultStore>` for `ConfigChanged` reloads), `config: Arc<RwLock<VaultConfig>>`, and `index: Arc<Mutex<VaultIndex>>`.
- HTTP handlers execute index reads inside `tokio::task::spawn_blocking` acquiring the mutex briefly; the background `VaultWatcher` consumer task runs incremental `sync` on a dedicated blocking task so axum worker threads are never blocked.

### 2.4 Backward Compatibility of HTTP API
- Keep existing route paths (`GET /api/notes`, `GET /api/note/{*path}`, `GET /api/tags`, `GET /api/graph`) and core JSON fields (`path`, `title`, `tags`, `dates`, `links`, `content`, `backlinks`, `nodes`, `edges`) intact while upgrading their data source to `VaultIndex` + `LinkResolver`.
- Add new endpoints:
  - `GET /api/search?q=<str>&mode=<fts|fuzzy>&tag=<tag>&limit=<n>`
  - `GET /api/audit`

---

## 3. Module Layout & Public Contracts

### 3.1 `crates/mica-core/src/query/`

```text
crates/mica-core/src/query/
├── mod.rs       // Public re-exports, NoteSummary, NoteDetail, list_notes, get_note, get_note_detail
├── detail.rs    // Internal SQL loaders for NoteDetail child tables
├── filter.rs    // NoteFilter, FrontmatterPredicate, NoteSort, SQL builder & post-filter
├── search.rs    // SearchQuery, SearchHit, FuzzyMatch, search_notes, fuzzy_find
├── snippet.rs   // UTF-8 safe raw-body snippet extraction
├── tags.rs      // TagCount, list_tags
├── links.rs     // OutgoingLink, Backlink, outgoing_links, backlinks
├── graph.rs     // GraphOptions, GraphNode, GraphEdge, VaultGraph, export_graph
└── tasks.rs     // TaskFilter, TaskRecord, list_tasks
```

Each production `.rs` file MUST stay under 500 lines (target <= 300 lines) and <= 120 chars/line (`rustfmt` width 100).

#### Core Types & Signatures

```rust
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NoteSummary {
    pub id: NoteId,
    pub title: String,
    pub frontmatter_format: FrontmatterFormat,
    pub tags: Vec<String>,
    pub aliases: Vec<String>,
    pub created: Option<String>,
    pub updated: Option<String>,
    pub extra: BTreeMap<String, serde_json::Value>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NoteDetail {
    pub summary: NoteSummary,
    pub content: String,
    pub headings: Vec<Heading>,
    pub outgoing_links: Vec<OutgoingLink>,
    pub backlinks: Vec<Backlink>,
    pub tasks: Vec<TaskItem>,
    pub assets: Vec<AssetRef>,
    pub diagnostics: Vec<Diagnostic>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum FrontmatterPredicate {
    KeyExists(String),
    Equals { key: String, value: serde_json::Value },
    Contains { key: String, needle: String },
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum NoteSort {
    #[default]
    PathAsc,
    TitleAsc,
    UpdatedDesc,
    CreatedDesc,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct NoteFilter {
    pub tags_all: Vec<String>,
    pub tags_any: Vec<String>,
    pub tags_none: Vec<String>,
    pub path_prefix: Option<String>,
    pub frontmatter: Vec<FrontmatterPredicate>,
    pub has_tasks: Option<bool>,
    pub has_unchecked_tasks: Option<bool>,
    pub created_after: Option<String>,
    pub created_before: Option<String>,
    pub updated_after: Option<String>,
    pub updated_before: Option<String>,
    pub sort: NoteSort,
    pub limit: Option<usize>,
    pub offset: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SearchHit {
    pub note: NoteSummary,
    pub score: f64,
    pub snippet: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FuzzyMatch {
    pub note: NoteSummary,
    pub score: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TagCount {
    pub tag: String,
    pub count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OutgoingLink {
    pub kind: LinkKind,
    pub raw_target: String,
    pub heading: Option<String>,
    pub alias: Option<String>,
    pub resolution: LinkResolution,
    pub span: Span,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Backlink {
    pub source_id: NoteId,
    pub source_title: String,
    pub raw_target: String,
    pub heading: Option<String>,
    pub alias: Option<String>,
    pub span: Span,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct GraphOptions {
    pub center: Option<NoteId>,
    pub depth: Option<usize>, // used when center is Some; default 1; bounds resolved BFS only
    pub include_unresolved: bool, // unresolved edges from visited sources are still added at depth 0
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GraphNode {
    pub id: String,
    pub title: String,
    pub tags: Vec<String>,
    pub resolved: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GraphEdge {
    pub source: String,
    pub target: String,
    pub kind: LinkKind,
    pub status: String, // "resolved" | "broken" | "ambiguous"
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VaultGraph {
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TaskFilter {
    pub checked: Option<bool>,
    pub note_id: Option<NoteId>,
    pub tag: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TaskRecord {
    pub note_id: NoteId,
    pub note_title: String,
    pub checked: bool,
    pub text: String,
    pub span: Span,
}
```

#### Core Query Functions
- `list_notes(index: &VaultIndex, filter: &NoteFilter) -> Result<Vec<NoteSummary>, MicaError>`
- `get_note(index: &VaultIndex, id: &NoteId) -> Result<Option<NoteSummary>, MicaError>`
- `get_note_detail(index: &VaultIndex, store: &VaultStore, id: &NoteId) -> Result<Option<NoteDetail>, MicaError>`
- `search_notes(index: &VaultIndex, store: Option<&VaultStore>, query: &str, filter: &NoteFilter, limit: usize) -> Result<Vec<SearchHit>, MicaError>`
- `fuzzy_find(index: &VaultIndex, pattern: &str, limit: usize) -> Result<Vec<FuzzyMatch>, MicaError>`
- `list_tags(index: &VaultIndex) -> Result<Vec<TagCount>, MicaError>`
- `outgoing_links(index: &VaultIndex, id: &NoteId) -> Result<Vec<OutgoingLink>, MicaError>`
- `backlinks(index: &VaultIndex, id: &NoteId) -> Result<Vec<Backlink>, MicaError>`
- `export_graph(index: &VaultIndex, options: &GraphOptions) -> Result<VaultGraph, MicaError>`
- `list_tasks(index: &VaultIndex, filter: &TaskFilter) -> Result<Vec<TaskRecord>, MicaError>`

### 3.2 `crates/mica-cli` Structure

```text
crates/mica-cli/src/
├── main.rs            // clap Parser + Subcommand dispatch
├── commands/
│   ├── mod.rs         // shared CommandError, open_vault, output helpers
│   ├── init.rs
│   ├── index.rs
│   ├── audit.rs
│   ├── parse.rs
│   ├── tags.rs        // migrated to VaultIndex + list_tags
│   ├── search.rs      // FTS + --fuzzy + --tag + --limit + --json
│   ├── backlinks.rs   // backlinks <note-id> [dir] [--json]
│   └── graph.rs       // graph [dir] [--center <id>] [--depth <n>] [--json]
└── server/
    ├── mod.rs         // serve entry, AppState, VaultWatcher background sync
    ├── dto.rs         // HTTP DTOs & query params
    └── routes.rs      // /api/notes, /api/note/{*path}, /api/search, /api/tags, /api/graph, /api/audit, static fallback
```

---

## 4. Ticket Breakdown

| Ticket | Scope | Deliverable & Verification |
|---|---|---|
| **M3-T1** | `mica-core` query core: `NoteSummary`, `NoteFilter` (`tags_all/any/none`, `path_prefix`, `frontmatter`, `has_tasks`, date range, sort, limit/offset), `search_notes` (FTS5 + filter + CJK-safe snippet), `fuzzy_find` (`nucleo-matcher`) | `crates/mica-core/src/query/{mod,filter,search,snippet}.rs` + `tests/query_search.rs`; `./scripts/check` & `cargo test --workspace` green |
| **M3-T2** | `mica-core` relational & graph queries: `list_tags`, `outgoing_links`, `backlinks`, `get_note_detail`, `export_graph` (full + local BFS neighborhood), `list_tasks` + full `lib.rs` re-exports | `crates/mica-core/src/query/{tags,links,graph,tasks}.rs` + `tests/query_graph.rs`; `./scripts/check` & `cargo test --workspace` green |
| **M3-T3** | `mica-cli` `clap` migration & query subcommands (`tags` migrated to index, new `search`, `backlinks`, `graph`; existing `init`/`index`/`audit`/`parse`/`serve` preserved) | `crates/mica-cli/src/main.rs` + `commands/{parse,tags,search,backlinks,graph}.rs` + `tests/cli_m3.rs`; `./scripts/check` & `cargo test --workspace` green |
| **M3-T4** | `mica serve` refactor (`server/{mod,dto,routes}.rs`, remove `collect_notes`, wire `VaultIndex` + `VaultWatcher`, add `/api/search` & `/api/audit`), `mica-web` alignment (`App.tsx` using `/api/search` & `/api/tags`), `README.md` CLI/API doc update | `crates/mica-cli/src/server/*`, `crates/mica-web/src/App.tsx`, `README.md`, HTTP integration tests; `./scripts/check`, `cargo test --workspace`, and `mica-web` typecheck/build green |

---

## 5. Verification Gates
- Every ticket must pass `./scripts/check` and `cargo test --workspace` on its branch before review and on `main` after fast-forward merge.
- No workspace deny lints bypassed without explicit English justification (CLI stdout/stderr only).
- Every production `.rs` file <= 500 lines, line width <= 120, zero numeric-suffix modules.
