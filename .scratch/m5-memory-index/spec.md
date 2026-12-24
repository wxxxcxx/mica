# M5: In-Memory Index Architecture Refactor

## 1. Background & Goals

Replace `mica`'s derived SQLite + FTS5 index (`.mica/index.db`, `rusqlite`) with a pure in-memory index built via Rayon parallel parsing and `tantivy` in-RAM BM25 search, with lock-free concurrent reads and incremental `notify` maintenance in daemon mode (`mica serve`).

### Core Principles
1. **Markdown files are the single source of truth**: No `.mica/index.db`, no `rusqlite`, no persistent cache files written to the vault.
2. **In-memory only**: Index lives purely in RAM; exits with the process and rebuilds on startup.
3. **Parallel full builds**: Use `rayon` for CPU-bound scanning/parsing/indexing so personal vaults (thousands to 20k notes) build in sub-second time.
4. **Two execution modes**:
   - **CLI mode (short-lived)**: Full scan -> Rayon parallel parse -> build in-memory graph & search index -> execute command -> exit.
   - **Daemon mode (`mica serve`, future LSP/MCP)**: Full build on startup -> incremental maintenance via `notify` (with debounce) -> manual (`POST /api/reindex`, Web UI, `mica reindex`), fallback (watcher overflow / batch >= 50), and optional periodic (`--reindex-interval`) atomic full rebuilds.
5. **Strict read-only watcher**: External file events (modify/create/delete/rename) ONLY update in-memory state (broken references become `Broken`). Automatic link rewriting is strictly limited to explicit `mica rename` / `POST /api/rename`.

---

## 2. Architecture & Module Design

### 2.1 Dependencies
- **Add to `crates/mica-core/Cargo.toml`**:
  - `rayon = "1"`
  - `tantivy = "0.22"`
  - `arc-swap = "1"`
- **Remove from `crates/mica-core/Cargo.toml` (in M5-T2)**:
  - `rusqlite` (and `libsqlite3-sys` from `Cargo.lock`)
- **Error model (`crates/mica-core/src/error.rs`)**:
  - Replace `MicaError::Sqlite(#[from] rusqlite::Error)` with `MicaError::Index(String)`.

### 2.2 In-Memory `VaultIndex` (`crates/mica-core/src/index/`)
All files must obey `AGENTS.md` limits (prod `.rs` <= 500 lines, line width <= 120, `<dir>/mod.rs`, no `unwrap`/`expect`/`panic`).

- `index/mod.rs`: `VaultIndex` struct & public API:
  - `VaultIndex::new(tokenizer: TokenizerKind) -> Result<Self, MicaError>`
  - `VaultIndex::build(store: &VaultStore, tokenizer: TokenizerKind) -> Result<(Self, SyncReport), MicaError>`
  - `pub fn tokenizer(&self) -> TokenizerKind`
  - `pub fn rebuild(&mut self, store: &VaultStore) -> Result<SyncReport, MicaError>`
  - `pub fn sync(&mut self, store: &VaultStore) -> Result<SyncReport, MicaError>`
  - `pub fn upsert_note(&mut self, store: &VaultStore, id: &NoteId) -> Result<bool, MicaError>`
  - `pub fn remove_note(&mut self, id: &NoteId) -> Result<bool, MicaError>`
  - `pub fn search_bm25(&self, query: &str, limit: usize) -> Result<Vec<(NoteId, f64)>, MicaError>`
  - `pub(crate)` read accessors for `query/*` and `audit/*` (`notes`, `get_entry`, `outgoing_links`, `backlinks`, `tags`, `all_links`, etc.).
- `index/snapshot.rs` (or `index/graph.rs`): In-memory structured store per note (`IndexedNote`):
  - `NoteSummary` (id, title, frontmatter_format, tags, aliases, created, updated, extra)
  - `headings: Vec<Heading>`, `tasks: Vec<TaskItem>`, `assets: Vec<AssetRef>`, `diagnostics: Vec<Diagnostic>`, `raw_links: Vec<LinkOccurrence>`
  - `content_hash: String` (blake3), `mtime_ns: i64`, `size: u64`
  - `LinkResolver` + precomputed `outgoing: BTreeMap<NoteId, Vec<OutgoingLink>>` and `backlinks: BTreeMap<NoteId, Vec<Backlink>>` + `tags: BTreeMap<String, BTreeSet<NoteId>>`.
  - Link resolution preserves deterministic priority (`exact path > unique stem > aliases > title`) and explicit `Resolved` / `Broken` / `Ambiguous` statuses.
- `index/plaintext.rs`: Pure function `extract_plain_text(body: &str) -> String` using `pulldown-cmark` to strip Markdown syntax for BM25 indexing (headings + body text included; filename/path excluded from BM25 text fields).
- `index/tokenizer.rs`: Tantivy custom tokenizers preserving `.mica.toml` `TokenizerKind`:
  - `CjkBigram`: lowercased ASCII/alphanumeric tokens + CJK character bigrams (with single-CJK fallback for 1-char queries).
  - `Trigram`: lowercased Unicode 3-grams (with fallback for <3-char tokens).
  - `Unicode61`: lowercased Unicode word tokenization (`SimpleTokenizer` + `LowerCaser`).
- `index/search.rs`: `SearchIndex` wrapping `tantivy::Index::create_in_ram()`:
  - Schema: `note_id` (`STRING | STORED`, untokenized exact key), `title` (`TEXT`, configured tokenizer), `body` (`TEXT`, configured tokenizer).
  - `IndexReader` for concurrent lock-free BM25 search (`QueryParser::for_index(&index, vec![title, body])` with title boost `2.0`).
  - `Mutex<IndexWriter>` for batch build (parallel text extraction via Rayon, sequential `add_document` + single `commit`) and incremental `upsert_document` (`delete_term(note_id)` + `add_document` + `commit` + `reader.reload()`) / `delete_document`.
- `index/live.rs` (M5-T3): `LiveVault` daemon coordinator:
  - Holds `current: ArcSwap<RwLock<VaultIndex>>`, `store: RwLock<VaultStore>`, `config: RwLock<VaultConfig>`, single-writer `write_lock: Mutex<()>`, and rebuild-window event buffer `pending_events: Mutex<Option<Vec<VaultWatchEvent>>>`.
  - Readers call `live.read_index()` (`Arc<RwLock<VaultIndex>>` -> shared read lock) — never blocked by a running full rebuild.
  - Incremental updates (`apply_watch_event`) acquire `write_lock`, mutate the current `VaultIndex` in place, and if `pending_events` is `Some(buf)` (rebuild in flight), append the event so it is replayed onto the new index before atomic swap.
  - Full rebuild (`rebuild_atomic`) runs `VaultIndex::build` off-lock via Rayon, then under `write_lock` replays any buffered events onto the new `VaultIndex` and atomically calls `current.store(Arc::new(RwLock::new(new_index)))`.

### 2.3 Watcher & Daemon Mode (`store/watcher.rs` & `mica-cli/src/server/`)
- `VaultWatchEvent`: add `RescanRequired` variant.
  - Emitted on `notify` error/overflow or when a single debounced batch touches `>= 50` markdown files.
  - Watcher remains strictly read-only.
- `mica serve`:
  - Replaces `Arc<Mutex<VaultRuntime>>` with `Arc<LiveVault>`.
  - `GET` handlers use `live.read_index()` (no write lock).
  - Write handlers (`POST /api/notes`, `PATCH /api/note/{*path}`, `POST /api/rename`) run via `live.write_with(...)` (serialized with coordinator, updates memory index immediately).
  - Adds `POST /api/reindex`: runs `spawn_blocking` -> `live.rebuild_atomic()`, returns JSON `SyncReport`.
  - Adds `--reindex-interval <secs>` (default `3600`, `0` disables) for optional periodic BM25 calibration.
- `mica reindex [--server <url>]`: CLI subcommand (default `http://127.0.0.1:3000`) sending `POST /api/reindex` to a running `mica serve` instance.
- `crates/mica-web`: adds a "Reindex" action button calling `POST /api/reindex` and refreshing tags/notes.

---

## 3. Ticket Breakdown

### M5-T1: In-Memory Index Engine & Tantivy BM25 (Additive)
- **Scope**: Add `rayon`, `tantivy`, `arc-swap` to `mica-core/Cargo.toml`; add `MicaError::Index(String)`; implement `index/plaintext.rs`, `index/tokenizer.rs` (tantivy tokenizers), `index/search.rs` (`SearchIndex`), `index/snapshot.rs` (`MemoryIndex` with Rayon parallel build, full graph/link/tag/task/frontmatter/audit data, incremental `upsert_note`/`remove_note`/`sync`/`rebuild`).
- **Verification**: Unit & integration tests covering Rayon parallel build, BM25 ranking (title+body, filename excluded), all 3 `TokenizerKind`s (CJK bigram, trigram, unicode61), incremental update removing stale terms, delete marking backlinks `Broken`, and ambiguity detection. Existing workspace stays 100% green (`./scripts/check` & `cargo test --workspace`).

### M5-T2: Switch `VaultIndex`, `query`, `audit`, `edit`, `cli` to Memory Index & Remove SQLite
- **Scope**: Promote `MemoryIndex` to `VaultIndex`; remove `rusqlite` dependency, `MicaError::Sqlite`, `index/schema.rs`, `index/rows.rs`, `VaultIndex::db_path()`, `VaultIndex::connection()`; rewrite `query/*` and `audit/mod.rs` to read directly from in-memory `VaultIndex`; update `edit/ops.rs`, `edit/rename.rs`, and `mica-cli` commands (`open_vault` uses `VaultIndex::build`); migrate SQLite-coupled tests (`index_sync.rs`, `audit_watcher.rs`, `cli_m2.rs`, `cli_m3.rs`) and assert no `.mica/index.db` is created.
- **Verification**: `rusqlite` absent from `Cargo.toml` and `Cargo.lock`; zero `.mica/index.db` created during CLI/test runs; `./scripts/check` & `cargo test --workspace` 100% green.

### M5-T3: Daemon `LiveVault` (ArcSwap + Incremental `notify` + Atomic Full Rebuild) & `POST /api/reindex` / `mica reindex`
- **Scope**: Implement `LiveVault` in `mica-core/src/index/live.rs`; add `VaultWatchEvent::RescanRequired` in `store/watcher.rs` (on notify errors or batch >= 50); migrate `mica-cli/src/server/` from `Mutex<VaultRuntime>` to `LiveVault`; add `POST /api/reindex`, `--reindex-interval`, and `mica reindex [--server <url>]`; add integration tests for <1s external edit/add/delete/rename reflection, read-only watcher invariant, non-blocking atomic `POST /api/reindex`, and `RescanRequired` auto-rebuild fallback.
- **Verification**: All new & existing tests pass; `./scripts/check` & `cargo test --workspace` 100% green.

### M5-T4: Web Panel Reindex Action & Documentation Alignment
- **Scope**: Add Reindex button to `crates/mica-web/src/App.tsx` calling `POST /api/reindex` and rebuild `crates/mica-web/dist/`; update `README.md` to document pure in-memory index architecture, `POST /api/reindex`, `mica reindex`, `--reindex-interval`, and remove `.mica/index.db` / SQLite references.
- **Verification**: `./scripts/check` & `cargo test --workspace` 100% green; grep confirms no stale `.mica/index.db` / `rusqlite` references in code or `README.md`.
