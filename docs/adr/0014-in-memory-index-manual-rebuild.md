# In-memory index with manual rebuild and atomic swap

The index is derived state: parallel scan plus in-memory BM25, rebuilt by bypass construction and atomic swap so queries keep serving the old index and editing is never locked. Watcher events maintain it incrementally and are buffered/replayed across a rebuild. Rebuild is manual only (CLI/API/panel); watcher overflow prompts instead of auto-rebuilding. Bad files degrade to diagnostics instead of making the Vault unopenable.
