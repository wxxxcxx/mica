# Element extension points (slim)

How an element declares itself once, so every surface renders it
generically instead of hand-writing per-element menu, toolbar,
popover or click code. Paths are relative to
`crates/mica-web/src/components/tiptap/`.

This is deliberately small. There is **no** unified Selection
model, no selection state machine, and no all-purpose descriptor
that describes schema, rendering, editors, and click handling.
An element definition only declares what surfaces actually
consume. If a future need outgrows this shape, extend it then,
with that need in hand.

## Layout and registration

```text
element-framework/              generic element framework (no element folders)
  definition.ts   ElementDefinition / ElementAction / ElementContext
  registry.ts     THE registry: one line per element + lookups
  actions.ts      generic block actions + per-surface assembly
  click.ts        click-matrix executor (decide/execute)
  helpers.ts      kindAction / slashChain / slash constructors
  inventory.ts    completeness checklist (below)
  ui.tsx          menu/toolbar renderers (official shadcn), ElementActionBar,
                  popover form shell (label/footer)
  overlay.tsx     ElementOverlay: inline editor popover shell (needs registry)

elements/
  shared/         cross-element helpers
    model.ts      pure logic (wiki target parsing/joining, markdown angleDest)
    ui.tsx        shared UI (image tools, math NodeView/editor, overlay tick)
  <name>/         EVERY definition of one element lives here, at most 4 files:
    index.ts      ElementDefinition (surfaces above), pure TS without JSX
    schema.ts(x)  Tiptap side: schema, tokenizer/serializer, input rules,
                  ProseMirror plugins; NodeView via a view factory from ./ui
    model.ts      element pure logic (optional)
    ui.tsx        the element's ONLY UI file: NodeView, editor popover,
                  overlays/tools (optional)
completionExtension.tsx  cross-element [[ / ![[ / # completion plugin (root)
readOnlyGuard.ts         read-only transaction guard (root)
extensions.ts            public re-export barrel (build.ts / tests / legacy imports)
```

Capability rule: an element uses the official Tiptap extension whenever the
official package exports one (wrapping it with `extend` for Markdown
round-trip or Mica syntax fixes); a custom node/extension is written only
when no official export exists. Display and the element definition stay
Mica's own either way. Cross-element plugins live at the `tiptap/` root next
to `build.ts` / `keymap.ts`; `build.ts` assembles every element's extension.
JSX lives only in `ui.tsx` files (element UI, framework UI, shared UI) plus
the editor shell components outside the element folders.

`element-framework/registry.ts` is the only registry: a static list, one
line per element, no plugin system, no dynamic loading. Adding
an element is a new `elements/<name>/` folder plus one line
there. List order is the kind-submenu order when several
elements match one block; slash and Turn-into entries sort by
their own `order` data. Lookups live beside the list:
`elementForType`, `elementsForBlock` (block match),
`elementAtSelection` (exact inline selection), `CLICK_MATRIX` /
`clickPolicyFor`, `turnIntoEntries`, `slashCatalogueSpecs` /
`slashExtraSpecs` / `slashSpecById` — all derived from the
definitions, so they cannot drift from them.

## The definition

One generic shape, `element-framework/definition.ts`; declare only the
slots that exist:

```ts
interface ElementDefinition {
  type: string;              // identity; usually the PM node/mark name
  label: { zh: string; en: string };
  icon: LucideIcon;
  match?: (ctx) => boolean;  // widen/narrow the default block match
  actions?: (ctx) => ElementAction[];
  click?: ClickPolicy;       // "none" | "edit-first" | "two-stage" | "activate"
  editor?: ComponentType<{ ctx; close }>;  // popover body
  at?: (state, pos) => ElementRange | null;
  slash?: SlashSpec[];
  turnInto?: TurnIntoSpec[];
}
```

- `type` is the default block match (`block.node.type.name ===
  type`). `match` widens it (list = three list nodes, image = a
  block containing an image) or narrows it (mermaid =
  codeBlock + language). A block can match several elements;
  each contributes its kind actions.
- `actions(ctx)` returns the element's own operations:
  kind-submenu entries for block elements, inline-bar entries
  for inline elements. Generic block operations (turn into /
  copy / cut / paste / duplicate / move / delete …) are added
  once by `elements/actions.ts`, never repeated per element.
  Each action is data — id, label, icon, group, per-surface
  `order` placement, `visible`/`disabled`/`active` predicates,
  optional `submenu(ctx)` — and its `run(ctx)` dispatches
  document transaction(s) only (or a clipboard write, or a
  request for a shell dialog whose confirmation transacts).
  Never DOM edits: surfaces re-render from the new document.
  Captured refs are revalidated before acting; a stale ref
  aborts instead of editing whatever now sits at the old
  position, and a no-op (edge move, drop on own boundary)
  dispatches nothing. `actions` must return `[]` when the
  context does not actually cover the element.
- `ctx` (`ElementContext`) is a plain object the caller builds:
  editor, host, primary block + effective block set, inline
  range, open position (`atPos`), table `axis`/`index`,
  surface, shell dialogs. Nothing is resolved behind the
  caller's back; element-specific coordinates (table row/col,
  list item) are derived by the element's own actions.
  Language/theme/toast are ambient (hooks / `trCurrent`), not
  context fields.
- `click` declares the policy; `elements/click.ts` is the one
  executor (`decideElementClick` / `executeElementClick`):
  edit-first = desktop plain click edits (popover),
  Mod/middle/reading click activates, touch is two-stage;
  two-stage = first click selects, second edits; activate =
  click acts; none = plain text behaviour. Shift/Alt and live
  text selections always belong to selection, under every
  policy.
- `editor` + `at` drive the inline popover (`element-framework/overlay.tsx`):
  `at` gives the element's exact range (selection detection,
  stale-request refusal, focus return); the editor body derives
  everything from `ctx.range` and writes only via transactions
  (wikiLink target + display name, tag rename, link URL + text;
  callout type/emoji via its NodeView icon dropdown). Click
  handlers and the shared Edit action request the popover by
  type + range only (`requestElementEdit`); a stale request
  renders nothing.
- `slash` entries generate the slash catalogue + fixed extras
  (`lib/slash.ts` keeps only scoring); `insert(ctx)` deletes
  the slash range and inserts. `turnInto` entries generate the
  one Turn-into list every surface shares; the conversion
  itself stays in `turninto.ts`.

Surfaces that consume definitions today: block menu
(`menus/block-menu.tsx`, context / More / overflow), desktop
block toolbar and mobile block bar (`menus/block-selection.tsx`,
`menus/mobile.tsx`), slash menu (`menus/slash.tsx`), table
row/column handles (`elements/table/ui.tsx`, same table actions with
`axis`/`index`; move omitted there because dragging the handle
reorders, kept in the whole-table menu as the non-drag path),
list item tools (`elements/list/ui.tsx`: drag handle plus add/delete;
dragging only measures sibling geometry and paints a drop
indicator, the reorder is one transaction on drop, within the
item's own parent list, subtree intact), inline selection
toolbar + editor popover (`element-framework/overlay.tsx`), link/tag
hover bars (`menus/link-hover.tsx`). All render through the
same two renderers (`element-framework/ui.tsx` for menus/toolbars,
`ElementActionBar` in `element-framework/ui.tsx` for the inline bar) —
official shadcn primitives, no element-type branches.

## Governing principle: official parsing, own display/behaviour

> 底层解析用官方的，显示和行为自己写；其他扩展也这样。

- **Data / parsing — official Tiptap extensions.** Schema,
  Markdown tokenizer/parser, and serializer come from the stock
  `@tiptap/extension-*` packages, assembled in `build.ts`;
  wrappers exist only to fix round-trip defects and must not
  grow behaviour. A definition never duplicates schema assembly.
- **Display — own.** NodeViews and overlays, never a fork of an
  official view.
- **Behaviour — own, declared here.** Menu/inline actions,
  click policy, editor popover, slash and turn-into live in the
  element's definition; everything else stays in the element's
  extension code.
- **No official equivalent — only then write the node** (wiki
  link/embed, callout, TOC, link card, tag decoration), keeping
  the data layer minimal. Callout is the example: schema attrs,
  tokenizer, serializer in `elements/callout/schema.ts`; NodeView and
  type/emoji editor in `elements/callout/ui.tsx`; type/emoji actions,
  click policy, slash, and turn-into declared in
  `elements/callout/index.ts` with attrs helpers in `model.ts`.

## Completeness inventory

`element-framework/inventory.ts` lists every PM node and mark type
exactly once, with the action ids its surfaces offer. Kind-action
ids (callout / list / table) are imported from their folders so
they cannot drift from the menus; the rest mirror their
definitions literally. Variants share their base node's entry
(mermaid = codeBlock, toggle heading = heading); #tag is a
decoration and claims no node name. The completeness test
(`tests/tiptap-extension-children.test.ts`) asserts the
inventory covers the live schema exactly, snapshots per-element
action ids literally, and checks every registered element is
inventoried — adding a node, mark, element, or action fails
until the inventory and snapshot are updated deliberately. The
inventory is a checklist, not a second definition system.

## Adding an element

1. **Data**: prefer the official extension; wrap only for
   round-trip fixes. Write an own node only if no official
   equivalent exists, kept to schema + tokenizer + serializer,
   assembled in `build.ts`.
2. **Display**: own NodeView/overlay; write attrs/content only
   via transactions.
3. **Definition**: create `elements/<name>/index.ts` exporting
   an `ElementDefinition` (`type` + `label` + `icon`, plus
   `match` / `actions` / `click` / `editor` + `at` / `slash` /
   `turnInto` only where they exist), and add one line to
   `element-framework/registry.ts`. Do not add per-element branches to
   menus, toolbars, handles, or the overlay — if a surface
   cannot render the element from the definition, extend the
   generic renderer.
4. **Inventory + tests**: add/update the inventory entry and
   the action snapshot; add operation tests (actions are
   transactions, so they test without a DOM).
