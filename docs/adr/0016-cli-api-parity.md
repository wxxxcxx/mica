# CLI and HTTP API are one-to-one

Every capability lands in core first, then both CLI and API with identical parameters and JSON shapes. Remote CLI mode is an API client (`--server` > `MICA_SERVER` > local). Exit codes are graded (usage, not found, conflict, auth, network) and mapped consistently between local and remote modes. Unknown fields and parameters are rejected, never silently ignored.
