# Rename refuses to rewrite ambiguous links

If any Ambiguous link in the Vault lists the note being renamed among its candidates, `rename_note` aborts before touching any file and reports the blockers (`MicaError::AmbiguousRename`). Rewriting such links would silently guess a target the user never chose. The tradeoff is that users must disambiguate those links first, or rename with the ambiguity still unresolved by editing files themselves.
