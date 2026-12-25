# System files live in `.mica/`; Inbox and Assets stay visible and configurable

Templates and the config file live under `.mica/` (`.mica/templates`, `.mica/config.toml`), which is always hidden and never indexed, so no hidden/ignored directory rule set is needed. Inbox and Assets are user content: they stay at the Vault root with capitalized default names (`Inbox`, `Assets`) and are configurable in the config file. Naming uses full words, not abbreviations.
