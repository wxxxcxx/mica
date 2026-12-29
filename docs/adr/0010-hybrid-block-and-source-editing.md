---
status: superseded by ADR-0018
---

# Hybrid editing: WYSIWYG for simple blocks, Markdown source for structural blocks

Notion-style block editing simulates a block data model that Mica does not have; the Vault is Markdown text. Simple blocks (paragraph, heading, list, task, quote) stay WYSIWYG because their behavior is enumerable. Structural blocks (table, code, Mermaid, math, callout) switch to Markdown source editing on click and render on blur, so table row/column edits are plain text edits with no simulated interactions. Block splitting and rendering belong to the Web layer; core only stores files and write transactions. A full-source mode remains as fallback.
