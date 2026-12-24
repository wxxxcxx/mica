# The filesystem watcher is strictly read-only

External file changes detected by the watcher only update the in-memory Index; links that no longer resolve become Broken. Automatic link rewriting happens solely through explicit `mica rename` / `POST /api/rename`. Letting the watcher rewrite files would make external edits (git checkout, sync tools, other editors) mutate user content behind their back, so we accept that external renames leave stale links until audited or renamed explicitly.
