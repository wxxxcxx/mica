# M2: Vault Configuration, File Store, SQLite/FTS5 Index & Audit

## 1. Goal & Scope

Build the persistence, indexing, watching, auditing, and initialization layer on top of M1 (`model`, `parse`, `resolve`) while preserving pure `.md` files as the single source of truth.

### In Scope (M2)
- **Vault configuration (`mica_core::config`)**: `.mica.toml` schema, zero-config defaults, load/save, configurable FTS5 tokenizer (`cjk_bigram` / `trigram` / `unicode61`), default frontmatter format, extra ignore patterns, and naming template.
- **Read-only vault store (`mica_core::store`)**: `ignore`-based `.md` scanning, safe vault-relative `NoteId` resolution (path traversal / symlink escape protection), file metadata extraction (`mtime_ns`, `size`, ISO-8601 `NoteTimestamps`), `blake3` content hashing, and debounced filesystem watching (`notify` + `notify-debouncer-mini`).
- **Derived SQLite + FTS5 index (`mica_core::index`)**: `.mica/index.db` (pure derived rebuildable cache), WAL mode, schema + tokenizer version tracking with automatic rebuild on mismatch, two-stage incremental sync (`(mtime_ns, size)` -> `blake3`), deterministic link resolution refresh via M1 `LinkResolver`, and configurable FTS5 tokenization (including pure-Rust `cjk_bigram` preprocessing so 2-character CJK terms match reliably without native SQLite extensions).
- **Vault audit engine (`mica_core::audit`)**: index-backed audit producing `broken_links`, `ambiguous_links`, `orphan_notes` (zero in-links), `isolated_notes` (zero in-links and zero out-links), `missing_assets` (missing local relative asset files, excluding external URLs), `parse_diagnostics`, and summary counts.
- **Minimal CLI commands (`mica-cli`)**:
  - `mica init [dir]` interactive wizard (using `dialoguer`, plus `--yes` non-interactive flags) to create `.mica.toml`.
  - `mica index [dir] [--rebuild]` to run sync/rebuild and print concise stats.
  - `mica audit [dir] [--json]` to print human-readable or JSON audit report.

### Out of Scope (Deferred)
- **M3**: Composable query DSL (`mica_core::query`), graph export, full `mica-cli` refactor (`clap` migration and migrating `serve`/`api_*` to `VaultIndex`), and `mica-web` updates.
- **M4**: Note creation/editing, Span-based format-preserving frontmatter write-back, safe rename with link rewriting.
- **M5**: Ecosystem extensions.

## 2. Design Principles & Dependencies

- **Reference**: Follow IWE (`iwe-org/iwe`, `liwe`) separation of pure parsing/graph vs storage/index; keep M1 `parse` and `resolve` zero-IO and untouched except where strictly needed.
- **Mature crates over hand-rolled code**:
  - `mica-core`:
    - `ignore` (vault file walking + `.gitignore` + ignore rules)
    - `blake3` (fast deterministic content hashing)
    - `rusqlite` with `features = ["bundled"]` (SQLite + FTS5, zero system lib dependency)
    - `notify` + `notify-debouncer-mini` (debounced FS watcher)
    - `toml` (already in `mica-core`, for `.mica.toml` serde)
    - `tempfile` (`dev-dependencies` for integration tests)
  - `mica-cli`:
    - `dialoguer` (interactive `mica init` prompts)
    - `tempfile` (`dev-dependencies` for CLI integration tests)
- **Module & Lint Constraints** (`AGENTS.md`):
  - Submodules use `<dir>/mod.rs`; never use `_1/_2` numeric suffixes.
  - Production `.rs` <= 500 lines (target <= 300); test `.rs` <= 1000 lines; line width <= 120 (rustfmt 100).
  - Workspace deny clippy lints (`unwrap_used`, `expect_used`, `panic`, `print_stdout`, etc.) strictly enforced; CLI stdout/stderr prints require explicit `#[allow(...)]` with English reason comments.

## 3. Target Module Layout

```text
crates/mica-core/src/
├── lib.rs                 // pub mod audit, config, error, index, model, parse, resolve, store + re-exports
├── error.rs               // MicaError extended with Io, Config, PathOutsideVault, Sqlite, Watch
├── config/
│   └── mod.rs             // VaultConfig, SearchConfig, TokenizerKind, NamingConfig, load/save
├── store/
│   ├── mod.rs             // VaultStore, ScannedFile, FileStat, scan/read/resolve_asset_exists
│   └── watcher.rs         // VaultWatcher, VaultWatchEvent
├── index/
│   ├── mod.rs             // VaultIndex, SyncReport, open/sync/rebuild/query helpers for audit
│   ├── schema.rs          // SCHEMA_VERSION, DDL, meta read/write, rebuild drop/create
│   ├── tokenizer.rs       // tokenize_for_fts(&str, TokenizerKind), cjk_bigram implementation
│   └── sync.rs            // incremental sync engine + LinkResolver recomputation
└── audit/
    └── mod.rs             // AuditReport, AuditSummary, BrokenLink, AmbiguousLink, MissingAsset, audit_vault

crates/mica-cli/src/
├── main.rs                // dispatch init/index/audit to commands::*, keep parse/tags/serve intact
└── commands/
    ├── mod.rs
    ├── init.rs            // mica init interactive wizard + non-interactive flags
    ├── index.rs           // mica index [--rebuild]
    └── audit.rs           // mica audit [--json]
```

## 4. Public Contracts

### 4.1 `mica_core::error::MicaError`
Extend `MicaError` (keeping `InvalidNoteId(String)`):
- `Io { path: PathBuf, source: std::io::Error }`
- `Config { path: PathBuf, message: String }`
- `PathOutsideVault(PathBuf)`
- `Sqlite(#[from] rusqlite::Error)` (added in T2)
- `Watch(String)` (added in T3)

### 4.2 `mica_core::config`
File name constant: `pub const CONFIG_FILE_NAME: &str = ".mica.toml";`

```rust
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TokenizerKind {
    #[default]
    CjkBigram,
    Trigram,
    Unicode61,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct SearchConfig {
    pub tokenizer: TokenizerKind,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct NamingConfig {
    pub template: String, // default: "{{slug}}"
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct VaultConfig {
    pub frontmatter_format: FrontmatterFormat, // default: FrontmatterFormat::Yaml
    pub ignore: Vec<String>,                   // extra ignore dir/path patterns
    pub search: SearchConfig,
    pub naming: NamingConfig,
}
```
Methods:
- `VaultConfig::load(vault_root: &Path) -> Result<Self, MicaError>` — returns `VaultConfig::default()` if `.mica.toml` does not exist; parses TOML if present.
- `VaultConfig::save(&self, vault_root: &Path) -> Result<PathBuf, MicaError>` — serializes pretty TOML to `<vault_root>/.mica.toml`.
- `TokenizerKind::as_str(&self) -> &'static str` — `"cjk_bigram" | "trigram" | "unicode61"`.

### 4.3 `mica_core::store`
Hard-ignored directory names (always excluded, matching `AGENTS.md:13`):
- `.git`, `.mica`, `node_modules`, `target`, and any hidden path segment starting with `.`.

```rust
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScannedFile {
    pub id: NoteId,
    pub abs_path: PathBuf,
    pub mtime_ns: i64,
    pub size: u64,
    pub timestamps: NoteTimestamps,
}

#[derive(Debug, Clone)]
pub struct VaultStore { /* canonical root + ignore config */ }
```
Methods:
- `VaultStore::new(root: impl AsRef<Path>, config: &VaultConfig) -> Result<Self, MicaError>` — canonicalizes `root`.
- `VaultStore::root(&self) -> &Path`
- `VaultStore::scan_markdown(&self) -> Result<Vec<ScannedFile>, MicaError>` — walks via `ignore::WalkBuilder`, filters `.md` (case-insensitive), validates canonical path stays inside `root`, returns sorted by `NoteId`.
- `VaultStore::read_note(&self, id: &NoteId) -> Result<(String, String), MicaError>` — returns `(content, blake3_hex)`; enforces path stays inside `root`.
- `VaultStore::hash_content(content: &str) -> String` — deterministic `blake3` hex digest.
- `VaultStore::asset_exists(&self, source: &NoteId, target: &str) -> bool` — checks relative to `source.parent_dir()` first, then vault root; returns `false` if path escapes vault root.

### 4.4 `mica_core::index`
Cache path: `<vault_root>/.mica/index.db` (parent `.mica/` created automatically).

SQLite pragmas on open:
- `PRAGMA journal_mode = WAL;`
- `PRAGMA foreign_keys = ON;`
- `PRAGMA busy_timeout = 5000;`

Tables:
- `meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)` — stores `schema_version` (`"1"`) and `tokenizer`.
- `notes(id TEXT PRIMARY KEY, title TEXT NOT NULL, frontmatter_format TEXT NOT NULL, created TEXT, updated TEXT, mtime_ns INTEGER NOT NULL, size INTEGER NOT NULL, content_hash TEXT NOT NULL, aliases_json TEXT NOT NULL, extra_json TEXT NOT NULL)`
- `tags(note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE, tag TEXT NOT NULL, source TEXT NOT NULL, span_start INTEGER NOT NULL, span_end INTEGER NOT NULL, PRIMARY KEY (note_id, tag, source, span_start))` (`source`: `"frontmatter"` with `span_start=-1, span_end=-1`, or `"inline"`).
- `headings(note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE, ord INTEGER NOT NULL, level INTEGER NOT NULL, text TEXT NOT NULL, span_start INTEGER NOT NULL, span_end INTEGER NOT NULL, PRIMARY KEY (note_id, ord))`
- `links(source_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE, ord INTEGER NOT NULL, kind TEXT NOT NULL, raw_target TEXT NOT NULL, target_heading TEXT, alias TEXT, status TEXT NOT NULL, target_id TEXT, candidates_json TEXT, span_start INTEGER NOT NULL, span_end INTEGER NOT NULL, PRIMARY KEY (source_id, ord))` (`status`: `"resolved" | "broken" | "ambiguous"`).
- `tasks(note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE, ord INTEGER NOT NULL, checked INTEGER NOT NULL, text TEXT NOT NULL, span_start INTEGER NOT NULL, span_end INTEGER NOT NULL, PRIMARY KEY (note_id, ord))`
- `assets(note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE, ord INTEGER NOT NULL, kind TEXT NOT NULL, target TEXT NOT NULL, alt TEXT, span_start INTEGER NOT NULL, span_end INTEGER NOT NULL, PRIMARY KEY (note_id, ord))`
- `diagnostics(note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE, ord INTEGER NOT NULL, kind TEXT NOT NULL, message TEXT NOT NULL, span_start INTEGER, span_end INTEGER, PRIMARY KEY (note_id, ord))`
- `notes_fts`:
  - `Unicode61`: `CREATE VIRTUAL TABLE notes_fts USING fts5(note_id UNINDEXED, title, body, tags, tokenize='unicode61')`
  - `Trigram`: `CREATE VIRTUAL TABLE notes_fts USING fts5(note_id UNINDEXED, title, body, tags, tokenize='trigram')`
  - `CjkBigram`: `CREATE VIRTUAL TABLE notes_fts USING fts5(note_id UNINDEXED, title, body, tags, tokenize='unicode61')` with `tokenize_cjk_bigram()` applied symmetrically to indexed text and FTS query terms.

`cjk_bigram` rule:
- Split input into contiguous CJK runs (Unified Ideographs `U+4E00..=U+9FFF`, Ext A `U+3400..=U+4DBF`, Hiragana/Katakana `U+3040..=U+30FF`, Hangul Syllables `U+AC00..=U+D7AF`) and non-CJK tokens.
- For a CJK run of length 1: emit the single character.
- For a CJK run of length >= 2: emit overlapping 2-char bigrams separated by spaces (e.g. `"索引架构"` -> `"索引 引架 架构"`).
- Non-CJK segments are emitted as-is separated by spaces so `unicode61` tokenizes English/numbers normally.

Incremental sync contract (`VaultIndex::sync(&mut self, store: &VaultStore) -> Result<SyncReport, MicaError>`):
1. Verify `meta.schema_version` and `meta.tokenizer`; if missing or mismatched, drop & recreate all tables (`rebuilt = true`).
2. Scan `store.scan_markdown()` and diff against `notes`:
   - Added: read, hash, `parse_note(id, &content, Some(timestamps))`, insert note + child tables + `notes_fts`.
   - Existing: if `(mtime_ns, size)` equal, skip (`unchanged += 1`); else read + hash — if `content_hash` equal, update `mtime_ns`/`size` only (`unchanged += 1`), else re-parse and replace rows (`updated += 1`).
   - Removed: delete from `notes` (cascades child tables) and `notes_fts` (`removed += 1`).
3. Link resolution:
   - If `rebuilt || added > 0 || removed > 0 || any_title_or_alias_changed`: build `LinkResolver` from all `notes` (`NoteRef`) and recompute `status`/`target_id`/`candidates_json` for all rows in `links` (`links_recomputed = true`).
   - Else if `updated > 0`: build `LinkResolver` from all `notes` and resolve `links` for updated notes only.
4. Commit in a single SQLite transaction.

Minimal search helper on `VaultIndex` (needed to verify FTS5 tokenizers in T2 tests, expanded in M3):
- `VaultIndex::search_fts(&self, query: &str, limit: usize) -> Result<Vec<NoteId>, MicaError>`

### 4.5 `mica_core::store::watcher`
```rust
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VaultWatchEvent {
    NoteChanged(NoteId),
    NoteRemoved(NoteId),
    ConfigChanged,
}
```
- `VaultWatcher::start(store: VaultStore, debounce: Duration) -> Result<(Self, std::sync::mpsc::Receiver<VaultWatchEvent>), MicaError>`
- Ignores `.mica/`, `.git/`, `node_modules/`, `target/`, hidden files (except `.mica.toml` -> `ConfigChanged`), and non-`.md` files.

### 4.6 `mica_core::audit`
```rust
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AuditSummary {
    pub total_notes: usize,
    pub broken_link_count: usize,
    pub ambiguous_link_count: usize,
    pub orphan_count: usize,
    pub isolated_count: usize,
    pub missing_asset_count: usize,
    pub diagnostic_count: usize,
}
```
- `audit_vault(index: &VaultIndex, store: &VaultStore) -> Result<AuditReport, MicaError>`
- External URL prefixes skipped for `missing_assets`: `http://`, `https://`, `data:`, `mailto:` (case-insensitive).
- Deterministic ordering across all output vectors (`source_id`, `span.start`, `note_id`).

### 4.7 `mica-cli` M2 Commands
- `mica init [dir] [--yes] [--force] [--tokenizer cjk_bigram|trigram|unicode61] [--frontmatter yaml|toml|json]`
  - Interactive when `--yes` is not passed; writes `.mica.toml`.
  - Refuses to overwrite existing `.mica.toml` unless `--force` is passed (exit code 1 with clear message).
- `mica index [dir] [--rebuild]`
  - Loads config, opens `VaultStore` + `VaultIndex`, runs `sync` or `rebuild`, prints summary line.
- `mica audit [dir] [--json]`
  - Runs `sync` first so audit reflects current disk state, then runs `audit_vault`, prints concise human summary or pretty JSON (`--json`).

## 5. Ticket Breakdown (Serial Execution, One Worker Per Ticket)

| Ticket | Scope | Key Verification |
|---|---|---|
| **M2-T1** | `config` (`.mica.toml` + `TokenizerKind`) + `store` (`VaultStore` scan/read/hash/asset_exists) + `MicaError` extension | `cargo test --workspace` + `./scripts/check` green; `tests/config_store.rs` covers defaults, round-trip, hard/custom ignores, path traversal rejection, timestamps & blake3 |
| **M2-T2** | `index` (`schema`, `tokenizer` incl. `cjk_bigram`, `sync`, `search_fts`) | `tests/index_sync.rs` covers cold sync, mtime+size skip, hash-only skip, content update, delete cascade, title/alias link recompute, tokenizer switch auto-rebuild, CJK 2-char FTS5 search |
| **M2-T3** | `store::watcher` (`VaultWatcher`) + `audit` (`audit_vault`, `AuditReport`) | `tests/audit_watcher.rs` covers broken/ambiguous links, orphan vs isolated notes, missing local assets vs external URLs, parse diagnostics, debounced watcher events |
| **M2-T4** | `mica-cli` commands (`init`, `index`, `audit`) in `src/commands/` | `crates/mica-cli/tests/cli_m2.rs` covers `init --yes`, `--force` guard, `index` / `--rebuild`, `audit` / `--json`, plus existing `parse`/`tags`/`serve` unbroken |
