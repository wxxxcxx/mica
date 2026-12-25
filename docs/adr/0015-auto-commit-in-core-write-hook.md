# Git auto-commit lives in the core write hook

Version history uses Git with debounced auto-commit (five minutes of silence, whole-Vault Markdown changes, author `mica <mica@localhost>`, skip during merge/rebase, attachments excluded via `.gitignore`). The hook lives in core so Web, CLI, and agent writes all enter history; serve-only auto-commit left holes. Mica never auto-initializes Git; enabling history is an explicit click. Optional remote push is off by default, uses system git credentials, never auto-merges, and file-sourced auto-push requires environment confirmation.
