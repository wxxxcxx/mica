# Git-backed version history reuses system git and is opt-in

Version history shells out to the system `git` binary instead of embedding a git library, keeping the dependency footprint and binary size unchanged. History is never initialized automatically: the user enables it explicitly (`mica` CLI or `POST /api/history/init`), and `.mica/` plus `attachments.dir` are kept in a managed `.gitignore` block so derived/internal files stay out of commits.

`mica serve` silently auto-commits pending Vault changes after a quiet debounce window (default 5 minutes) so users get checkpoints without manual commits; one-shot CLI commands never auto-commit. The Vault remains local-first: `history.auto_push` defaults to `false`, and pushing to a configured remote is an explicit opt-in exception to the local-folder rule. The read-only watcher decision (ADR-0002) still applies to Notes and links; auto-commit only writes `.git/` metadata and the managed `.gitignore` block.
