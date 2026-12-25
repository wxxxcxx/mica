# Mica

Mica is a local-first Markdown knowledge base: a plain folder of Markdown files, plus thin tooling that derives metadata, links, and search from it.

## Vault and notes

**Vault**:
A directory of plain `.md` files that is the single source of truth; everything else is derived from it.
_Avoid_: library, workspace, database

**Note**:
A single Markdown file in the Vault, identified by its vault-relative path.
_Avoid_: document, page, file

**NoteId**:
The normalized vault-relative path of a Note, using `/` separators and keeping the `.md` extension.
_Avoid_: note path, key

**Frontmatter**:
An optional metadata block at the top of a Note, written in YAML (`---`), TOML (`+++`), or JSON (`{...}`).
_Avoid_: header, metadata block

**Inline tag**:
A `#tag` written in a Note's body outside headings and code.
_Avoid_: hashtag

**Alias**:
An alternative name declared in a Note's Frontmatter that links may target.
_Avoid_: nickname

**Cover**:
A first-class Frontmatter visual field holding a Vault-relative image path or URL for a Note.

**Icon**:
A first-class Frontmatter visual field holding an emoji or Vault-relative asset path for a Note.

**Wikilink**:
A `[[note]]`-style link in a Note's body, optionally with `#heading` and `|alias`.
_Avoid_: wiki link, double-bracket link

**Markdown link**:
A relative `[text](note.md)` link in a Note's body pointing at another Note.
_Avoid_: relative link

**Task**:
A Markdown task-list item (`- [ ]` or `- [x]`) inside a Note.
_Avoid_: todo, checkbox

**Asset**:
A local non-Markdown file (image or binary) referenced from a Note.
_Avoid_: resource

**Attachment**:
A Vault Asset managed under `attachments.directory` (default `Assets/`) with upload, reference tracking and protected deletion.
_Avoid_: resource, file

**Orphan attachment**:
An Attachment under `attachments.directory` not referenced by any Note in the Vault.
_Avoid_: unused asset, dangling file

**Template**:
A plain Markdown file under the fixed `.mica/templates/` directory used to create new Notes via pure variable substitution and Frontmatter merging; `.mica/` is always hidden and never indexed, so templates stay out of the Index, link graph and folder tree.
_Avoid_: snippet, macro

**Inbox**:
The inbox folder (`inbox.directory`, default `Inbox/`) holding timestamped quick-capture Notes awaiting organization.
_Avoid_: scratchpad, daily note

**Capture**:
Creating a timestamped Note in the Inbox (`Inbox/YYYY-MM-DD-HHmm.md` by default) from quick input.

**Promote**:
Moving an Inbox Note out of the inbox directory while keeping its timestamp filename and registering that timestamp as an Alias.

**Trash entry**:
A soft-deleted Note or Folder moved atomically under `.mica/trash/`; excluded from the Index and link graph, never rewrites other Notes' links, and purged only manually.
_Avoid_: recycle bin, soft-delete, deleted note

## Links and resolution

**Resolved link**:
A link whose target uniquely identifies one Note in the Vault.

**Broken link**:
A link whose target matches no Note in the Vault.

**Ambiguous link**:
A link whose target matches multiple Notes in the Vault; it stays unresolved until made specific.
_Avoid_: conflict link

**Unlinked mention**:
A plain-text occurrence of a Note's title or Alias in another Note's body outside code, HTML, and existing links.
_Avoid_: implicit link, plain mention

## Index and audit

**Index**:
The derived in-memory view of a Vault (metadata, link graph, BM25 search); rebuilt from Markdown and never persisted.
_Avoid_: database, cache, index.db

**Reindex**:
A full rebuild of the Index from the Vault.

**Live vault**:
The daemon-mode coordinator that keeps the Index current from filesystem events and swaps in rebuilt indexes atomically.
_Avoid_: runtime, daemon state

**Orphan note**:
A Note with no incoming links.
_Avoid_: dangling note

**Isolated note**:
A Note with neither incoming nor outgoing links.
_Avoid_: dead note

**Missing asset**:
An Asset referenced by a Note that does not exist in the Vault.

**Diagnostic**:
A recoverable parse problem attached to a Note, such as invalid or unclosed Frontmatter.
_Avoid_: warning, error

**Audit**:
A health report of a Vault covering broken and ambiguous links, orphan and isolated notes, missing assets, and Diagnostics.

## Version history

**Version history**:
Optional git-backed history of a Vault using the system `git` binary, enabled explicitly and stored in the Vault's `.git` directory.
_Avoid_: sync, backup service

**Revision**:
A git commit identifier used to read or restore an earlier version of a Note.
_Avoid_: snapshot, version number

**Auto-commit**:
A silent `mica serve` background commit of pending Vault changes after a quiet debounce period, authored as `mica <mica@localhost>`; optional remote pushing is opt-in.

## Editing

**Rename plan**:
The dry-run description of the link edits and blockers a Note rename would produce.
_Avoid_: rename preview

**Folder**:
A vault-relative directory grouping Notes; it can be created, listed, moved or renamed, and folder moves rewrite links including inbound and outbound Markdown links.
_Avoid_: directory

**Move plan**:
The dry-run description of a Note or Folder move: the moved Note paths, the link edits and the Ambiguity blockers it would produce.
_Avoid_: move preview

**Move report**:
The outcome of executing a Note or Folder move: moved Note paths, rewritten link count and updated Notes.
_Avoid_: move result

**Tag operation plan**:
The dry-run description of a vault-wide tag rename, merge or delete: the operation, source tags, optional target tag and per-Note edit counts.
_Avoid_: tag preview

**Tag operation report**:
The outcome of executing a vault-wide tag rename, merge or delete: updated Notes and frontmatter/inline edit counts.
_Avoid_: tag result

**Ambiguity blocker**:
An Ambiguous link that lists a renamed or moved Note among its candidates, preventing a safe automatic rename or move.
_Avoid_: conflict
