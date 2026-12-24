# M4 Spec: `mica-core` Safe Write, Format-Preserving Edit & Refactoring

- **Milestone**: M4 (`M1 Parse & Model` -> `M2 Index & Audit` -> `M3 Query & Consumer Alignment` -> **`M4 Safe Write & Refactor`** -> `M5 Ecosystem`)
- **Baseline**: `main` @ `9b7be84` (M3 closed, 128 workspace tests green, `./scripts/check` green)
- **Status**: Approved for implementation

---

## 1. Goals & Non-Goals

### Goals
1. **Safe atomic persistence in `VaultStore`** (`store/write.rs`):
   - Path-escape and symlink-escape protection (`resolve_write_path`) for all write/create/move/delete operations, rejecting `..`, hidden/hard-ignored segments (`.git`, `.mica`, `node_modules`, `target`), and symlink targets escaping the vault root.
   - Atomic file writes via same-directory temporary file + `persist` (`tempfile::NamedTempFile`), preventing partial/corrupted Markdown files on crash.
2. **Pure, zero-IO Span-based editing in `mica_core::edit`**:
   - Format-preserving frontmatter patching (`update_frontmatter`): preserves `FrontmatterFormat` (YAML `---`, TOML `+++` via `toml_edit` retaining comments/order, JSON `{...}`), preserves `extra` fields, keeps note body byte-for-byte identical via `Frontmatter.span`, and **refuses** to overwrite `InvalidFrontmatter` / `UnclosedFrontmatter` notes.
   - Span-based body edits: `toggle_task` (toggles `[ ]` / `[x]` inside `TaskItem.span` without altering surrounding text), `append_body`, and `rewrite_link_span` (replaces only the inner target inside `LinkOccurrence.span`, preserving `[[...]]` vs `[text](...)`, `#heading`, `|alias`, `<...>` and link title).
   - Note creation rendering (`render_new_note`): honors `VaultConfig.naming.template` (`{{slug}}`, `{{title}}`, `{{date}}`) and `VaultConfig.frontmatter_format`.
3. **Safe rename / move with link rewriting (`plan_rename`, `rename_note`)**:
   - Separates dry-run planning (`plan_rename`) from execution (`rename_note`).
   - **Refuses silent rewriting when ambiguous links exist**: if any `Ambiguous` link in the vault lists `from` among its `candidates`, `rename_note` aborts before touching any file and returns `MicaError::AmbiguousRename { from, blockers }`.
   - Rewrites all `Resolved` incoming links in reverse byte-offset order per file, choosing a minimal unambiguous target so the rename never introduces a new ambiguity.
   - Updates relative Markdown links *inside* the moved note when `from.parent_dir() != to.parent_dir()`.
   - Syncs `VaultIndex` once after applying all atomic writes.
4. **Consumer alignment (`mica-cli` & `mica serve`)**:
   - CLI subcommands: `mica new`, `mica edit`, `mica rename` (`--dry-run`, `--json`).
   - HTTP write endpoints: `POST /api/notes`, `PATCH /api/note/{*path}`, `POST /api/rename` (`409 Conflict` on ambiguity or existing target).
   - Update `README.md` with M4 CLI and HTTP write surfaces.

### Non-Goals (Out of Scope)
- **M5**: LSP server, MCP server, plugin hooks, multi-vault workspace.
- Rich WYSIWYG Markdown editor UI in `mica-web`.
- Changing `.mica/index.db` `schema_version` (`"1"` remains unchanged).
- Auto-resolving ambiguous links or silently overwriting malformed frontmatter.

---

## 2. Architecture & Design Decisions

### 2.1 Pure Edit Core vs I/O Ops
- Following IWE (`iwe-org/iwe`, `liwe`) and M1–M3 conventions:
  - `parse`, `resolve`, `query` remain strictly read-only.
  - `edit/{frontmatter,body,create}.rs` are **pure, zero-IO** string transformations operating on `&str` + `Span` — trivially testable without disk I/O.
  - `store/write.rs` provides low-level atomic file I/O with path containment checks.
  - `edit/{ops,rename}.rs` orchestrate pure transforms + atomic `VaultStore` writes + `VaultIndex::sync`.

### 2.2 Mature Dependencies
- `crates/mica-core/Cargo.toml`:
  - Promote `tempfile = "3"` from `[dev-dependencies]` to `[dependencies]` for atomic same-dir temp-file writes.
  - Add `toml_edit = "0.22"` for comment- and order-preserving TOML frontmatter patching.
- No new dependencies in `crates/mica-cli`.

### 2.3 Error Model (`crates/mica-core/src/error.rs`)
Add M4 variants to `MicaError`:
```rust
#[error("note not found: {0}")]
NoteNotFound(NoteId),
#[error("note already exists: {0}")]
NoteAlreadyExists(NoteId),
#[error("malformed frontmatter in {id}: {message}")]
MalformedFrontmatter { id: NoteId, message: String },
#[error("ambiguous links block renaming {from} ({} blockers)", blockers.len())]
AmbiguousRename { from: NoteId, blockers: Vec<AmbiguousLink> },
#[error("invalid operation: {0}")]
InvalidOperation(String),
```

### 2.4 Span-Based Rewriting Contracts
- **Frontmatter (`Frontmatter.span`)**:
  - `span` excludes BOM, includes opening & closing delimiters, excludes trailing newline after closing delimiter.
  - Replacing `&content[span.start..span.end]` with the newly serialized frontmatter block preserves BOM, line endings after the block, and the entire body byte-for-byte.
  - When `FrontmatterFormat::None` and the patch adds fields, serialize using the target format (default `VaultConfig.frontmatter_format`; if `None`, default to `Yaml`) and prepend `<block>\n\n` (after optional BOM).
  - If `extract_frontmatter` produces any `Diagnostic` (`InvalidFrontmatter` / `UnclosedFrontmatter`), return `Err(MicaError::MalformedFrontmatter { .. })`.
- **Links (`LinkOccurrence.span`)**:
  - Wiki `[[target#heading|alias]]`: inside `&content[span.start..span.end]`, locate after `[[` and before the first `#`, `|`, or `]]`; replace only that trimmed target slice, preserving surrounding syntax, `#heading`, and `|alias`.
  - Markdown `[text](dest "title")`: inside `&content[span.start..span.end]`, locate `](` then optional `<` up to `#`, whitespace, `>`, or `)`; replace only the path slice, preserving `[text]`, `#heading`, `"title"`, and `<...>` delimiters.
  - Multiple rewrites in the same file MUST be sorted by `span.start` descending (and verified non-overlapping) before splicing.
- **Tasks (`TaskItem.span`)**:
  - Inside `&content[span.start..span.end]`, find the first `[ ]`, `[x]`, or `[X]` marker after the list bullet (`-`/`*`/`+` or ordered `1.`) and replace only the single character inside `[...]`.

---

## 3. Module Layout & Public Contracts

### 3.1 `crates/mica-core`

```text
crates/mica-core/src/
├── error.rs              // + NoteNotFound, NoteAlreadyExists, MalformedFrontmatter, AmbiguousRename, InvalidOperation
├── store/
│   ├── mod.rs            // existing read/scan + pub(crate) path helpers
│   ├── write.rs          // resolve_write_path, write_note_atomic, create_note_atomic, move_note, delete_note
│   └── watcher.rs
└── edit/
    ├── mod.rs            // re-exports
    ├── frontmatter.rs    // FrontmatterPatch, update_frontmatter
    ├── body.rs           // toggle_task, append_body, rewrite_link_span, apply_span_edits
    ├── create.rs         // CreateNoteOptions, render_new_note, slugify
    ├── ops.rs            // create_note, patch_frontmatter, toggle_note_task, append_note_body
    └── rename.rs         // PlannedLinkEdit, RenamePlan, RenameReport, plan_rename, rename_note
```

#### Key Public Types & Functions

```rust
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct FrontmatterPatch {
    pub title: Option<String>,
    pub add_tags: Vec<String>,
    pub remove_tags: Vec<String>,
    pub add_aliases: Vec<String>,
    pub remove_aliases: Vec<String>,
    pub set_extra: BTreeMap<String, serde_json::Value>,
    pub unset_extra: Vec<String>,
    pub updated: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CreateNoteOptions {
    pub title: String,
    pub path: Option<NoteId>,        // explicit NoteId overrides folder + naming template
    pub folder: Option<String>,      // relative folder prefix when path is None
    pub tags: Vec<String>,
    pub aliases: Vec<String>,
    pub format: Option<FrontmatterFormat>, // overrides VaultConfig.frontmatter_format
    pub body: Option<String>,
    pub date: Option<String>,        // ISO YYYY-MM-DD for {{date}} and created
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlannedLinkEdit {
    pub source_id: NoteId,
    pub kind: LinkKind,
    pub span: Span,
    pub old_target: String,
    pub new_target: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RenamePlan {
    pub from: NoteId,
    pub to: NoteId,
    pub link_edits: Vec<PlannedLinkEdit>,
    pub ambiguous_blockers: Vec<AmbiguousLink>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RenameReport {
    pub from: NoteId,
    pub to: NoteId,
    pub rewritten_links: usize,
    pub updated_notes: Vec<NoteId>,
}
```

Pure functions (`mica_core::edit`):
- `update_frontmatter(id: &NoteId, content: &str, patch: &FrontmatterPatch, default_format: FrontmatterFormat) -> Result<String, MicaError>`
- `toggle_task(content: &str, task_index: usize, checked: Option<bool>) -> Result<String, MicaError>`
- `append_body(content: &str, text: &str) -> String`
- `rewrite_link_span(content: &str, span: Span, kind: LinkKind, new_target: &str) -> Result<String, MicaError>`
- `render_new_note(options: &CreateNoteOptions, config: &VaultConfig) -> Result<(NoteId, String), MicaError>`

Store & Ops functions:
- `VaultStore::{write_note_atomic, create_note_atomic, move_note, delete_note}`
- `create_note(store: &VaultStore, index: &mut VaultIndex, config: &VaultConfig, options: &CreateNoteOptions) -> Result<NoteSummary, MicaError>`
- `patch_frontmatter(store: &VaultStore, index: &mut VaultIndex, config: &VaultConfig, id: &NoteId, patch: &FrontmatterPatch) -> Result<NoteSummary, MicaError>`
- `toggle_note_task(store: &VaultStore, index: &mut VaultIndex, id: &NoteId, task_index: usize, checked: Option<bool>) -> Result<bool, MicaError>`
- `append_note_body(store: &VaultStore, index: &mut VaultIndex, id: &NoteId, text: &str) -> Result<(), MicaError>`
- `plan_rename(index: &VaultIndex, store: &VaultStore, from: &NoteId, to: &NoteId) -> Result<RenamePlan, MicaError>`
- `rename_note(store: &VaultStore, index: &mut VaultIndex, from: &NoteId, to: &NoteId) -> Result<RenameReport, MicaError>`

### 3.2 `crates/mica-cli`
- New CLI subcommands:
  - `mica new <title> [dir] [--path <id>] [--folder <dir>] [--tag <t>...] [--format <yaml|toml|json|none>] [--body <text>] [--json]`
  - `mica edit <note_id> [dir] [--set-title <t>] [--add-tag <t>...] [--remove-tag <t>...] [--set <k=v>...] [--unset <k>...] [--toggle-task <idx>] [--append <text>] [--json]`
  - `mica rename <from_id> <to_id> [dir] [--dry-run] [--json]`
- New HTTP routes in `server/routes.rs`:
  - `POST /api/notes` -> `201 Created` (`NoteSummaryDto`) | `409 Conflict` (`NoteAlreadyExists`) | `400 Bad Request`
  - `PATCH /api/note/{*path}` -> `200 OK` (`NoteDetailDto`) | `404 Not Found` | `400 Bad Request` (`MalformedFrontmatter`/`InvalidOperation`)
  - `POST /api/rename` -> `200 OK` (`RenamePlan` when `dry_run: true`, else `RenameReport`) | `409 Conflict` (`AmbiguousRename` / `NoteAlreadyExists`) | `404 Not Found`

---

## 4. Ticket Breakdown

| Ticket | Scope | Deliverable & Verification |
|---|---|---|
| **M4-T1** | `MicaError` write variants + `store/write.rs` atomic safe I/O + pure zero-IO `edit/{mod,frontmatter,body,create}.rs` (`tempfile` in deps, `toml_edit = "0.22"`) | `store/write.rs`, `edit/{mod,frontmatter,body,create}.rs`, `tests/edit_pure.rs`, `tests/store_write.rs`; `./scripts/check` & `cargo test --workspace` green |
| **M4-T2** | High-level `edit/{ops,rename}.rs` (`create_note`, `patch_frontmatter`, `toggle_note_task`, `append_note_body`, `plan_rename`, `rename_note` with ambiguity refusal & cross-folder relative link update) + `lib.rs` re-exports | `edit/{ops,rename}.rs`, `lib.rs`, `tests/rename_ops.rs`; `./scripts/check` & `cargo test --workspace` green |
| **M4-T3** | `mica-cli` write subcommands (`new`, `edit`, `rename` with `--dry-run` & `--json`) + end-to-end CLI tests | `commands/{new,edit,rename}.rs`, `main.rs`, `tests/cli_m4.rs`; `./scripts/check` & `cargo test --workspace` green |
| **M4-T4** | `mica serve` write endpoints (`POST /api/notes`, `PATCH /api/note/{*path}`, `POST /api/rename`) + HTTP write integration tests + `README.md` update | `server/{dto,routes}.rs`, `tests/serve_write_api.rs`, `README.md`; `./scripts/check` & `cargo test --workspace` green |

---

## 5. Verification Gates
- Every ticket must pass `./scripts/check` and `cargo test --workspace` on its branch before review and on `main` after fast-forward merge.
- Production `.rs` files <= 500 lines (target <= 300), test files <= 1000 lines, line width <= 120, zero numeric-suffix modules.
