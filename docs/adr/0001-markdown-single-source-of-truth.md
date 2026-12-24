# Markdown files are the single source of truth

A Vault is a plain folder of Markdown files, and nothing else in it is authoritative. The Index is derived purely in memory from those files on every start; no database or on-disk cache is written into the Vault (an earlier SQLite + FTS5 index was removed for this reason). This keeps user data portable and inspectable with any editor, at the cost of rebuilding the Index on startup and discarding incremental state when the process exits.
