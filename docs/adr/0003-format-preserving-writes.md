# Writes preserve frontmatter format and refuse malformed notes

All write operations patch the source byte spans instead of re-serializing a Note: YAML, TOML, and JSON Frontmatter keep their original format (including comments and field order), and the body stays byte-for-byte identical. Writes are atomic (same-directory temp file + rename), and notes with invalid or unclosed Frontmatter are refused rather than silently overwritten. The tradeoff is a more complex span-based edit path and the inability to "fix" malformed files automatically.
