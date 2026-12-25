# Tiptap migration prototype

Headless Markdown round-trip validation for the Tiptap migration evaluation.
This package is **not** wired into the Mica editor (`crates/mica-web`) and
must not be imported by it; it exists so the fidelity claims in
`docs/design/tiptap-migration.md` and ADR 0019 are reproducible.

```sh
npm install
npm test       # 75 round-trip cases + 2 UI-package smoke tests
npm run demo   # one full note through parse -> JSON -> serialize
```

- `extensions.mjs` — custom nodes Mica syntax needs on top of stock Tiptap:
  `WikiLink` (`[[x|alias]]`), `WikiEmbed` (`![[img.png|400]]`, note embeds),
  `Callout` (`> [!NOTE]`), `MicaHardBreak` (table-cell `<br>`), plus strict
  inline-math tokenising and angle-bracket link/image destinations.
  Highlight (`==`), mathematics (`$` / `$$`), Mermaid fences, GFM tables and
  task lists are stock and need no custom code.
- `roundtrip.test.mjs` — exact / normalized / lossy cases. The lossy cases
  pin known corruption (frontmatter, footnotes, raw HTML, ...) so it can
  never silently get worse; see the design doc before "fixing" a failure by
  editing an expectation.
- `ui-imports.test.mjs` — proves the template-inventory UI packages
  (drag handle, bubble/floating menus, suggestion, file handler, details,
  code-block-lowlight) install and import at the pinned version. Behaviour
  still needs a browser prototype.

All `@tiptap/*` packages are pinned to the same exact version (3.35.3);
`@tiptap/markdown` is beta upstream, so upgrades must re-run this suite first.
