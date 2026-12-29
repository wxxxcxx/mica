# Element extension points (slim)

How a block element declares its menu actions, so surfaces render
them generically instead of hand-writing per-element menu code.
Paths are relative to `crates/mica-web/src/components/tiptap/`.

This is deliberately small. There is **no** unified Selection
model, no selection state machine, and no all-purpose descriptor
that describes schema, rendering, editors, and click handling.
Selection, click behaviour, NodeViews, and toolbars stay in their
existing modules; an element definition only declares menu
behaviour. If a future need outgrows this shape, extend it then,
with that need in hand.

## The definition

One generic shape, `elements/definition.ts`:

```ts
type ElementDefinition = {
  type: string | readonly string[];  // PM node type name(s)
  label: Label;                      // block-menu submenu trigger
  icon: LucideIcon;
  actions: (ctx: ElementActionContext) => ElementAction[];
  click?: ClickPolicy;   // "none" | "edit-first" | "two-stage" | "activate"
  slash?: { id; group; label; description; keywords };
  turnInto?: { id; label; icon; insert: (ctx) => boolean };
};
```

- `actions(ctx)` returns the element's menu entries for one block
  (`ctx`: editor, block, optional open position, table axis/index,
  ordered-start dialog callback). Each action's `run()` dispatches
  document transaction(s) only — never DOM edits — so surfaces
  re-render from the new document. Captured refs are revalidated
  before acting; a stale ref aborts instead of editing whatever
  now sits at the old position, and a no-op (edge move, drop on
  own boundary) dispatches nothing.
- `click` is a declaration for documentation, not an executor:
  each element's existing handlers implement the policy.
- `slash` is metadata pinned to `lib/slash.ts` by test; the slash
  list is not generated from definitions. `turnInto`, where
  declared, feeds the turn-into list entry (callout today).

## Layout and registration

```text
elements/
  definition.ts     ElementDefinition / ElementAction / context
  index.ts          registration: one line per element + elementFor(type)
  inventory.ts      completeness list (below)
  callout/index.ts  calloutElement
  list/index.ts     listElement   (bulletList/orderedList/taskList)
  table/index.ts    tableElement
```

`elements/index.ts` is the only registry: a static array, one
line per element, looked up by node type via `elementFor(type)`.
No plugin system, no dynamic loading.

Surfaces that consume definitions today:

- Block menu (`menus/block-menu.tsx`): one generic submenu per
  registered element, rendered by `menus/element-actions.tsx`
  (official shadcn Dropdown/Context primitives; separators,
  submenus, danger, disabled, shortcuts). Code and image
  submenus are still hand-written there.
- Table row/column handles (`tableui.tsx`): the same table
  actions with `axis`/`index`; move is omitted there because
  dragging the handle reorders. The whole-table menu keeps move
  as the non-drag path.
- List item tools (`overlays.tsx`): drag handle plus add/delete
  buttons. Dragging only measures sibling geometry and paints a
  drop indicator; the reorder is one transaction on drop, within
  the item's own parent list, subtree intact.

## Governing principle: official parsing, own display/behaviour

> 底层解析用官方的，显示和行为自己写；其他扩展也这样。

- **Data / parsing — official Tiptap extensions.** Schema,
  Markdown tokenizer/parser, and serializer come from the stock
  `@tiptap/extension-*` packages; wrappers exist only to fix
  round-trip defects and must not grow behaviour.
- **Display — own.** NodeViews and overlays, never a fork of an
  official view.
- **Behaviour — own, declared here.** Menu actions (and, where
  they exist, click policy / slash / turn-into) live in the
  element's definition; everything else stays in the element's
  extension code.
- **No official equivalent — only then write the node** (wiki
  link/embed, callout, TOC, link card, tag), keeping the data
  layer minimal. Callout is the example: schema attrs, tokenizer,
  serializer, and NodeView in `extensions/callout.tsx` (assembled
  in `build.ts` like every other extension); type/emoji actions,
  `click: "none"`, slash, and turn-into declared in
  `elements/callout/index.ts`.

## Completeness inventory

`elements/inventory.ts` lists every PM node and mark type exactly
once, with the action ids its surfaces offer. Registered
elements' ids are imported from their folders so they cannot
drift from the menus; unregistered elements carry literal ids
for their hand-written surfaces. The completeness test
(`tests/tiptap-extension-children.test.ts`) asserts the inventory
covers the live schema exactly and snapshots per-element action
ids literally — adding a node, mark, or action fails until the
inventory and snapshot are updated deliberately. The inventory
is a checklist, not a second definition system.

## Adding an element

1. **Data**: prefer the official extension; wrap only for
   round-trip fixes. Write an own node only if no official
   equivalent exists, kept to schema + tokenizer + serializer.
2. **Display**: own NodeView/overlay; write attrs/content only
   via transactions.
3. **Definition**: create `elements/<name>/index.ts` exporting an
   `ElementDefinition` (`type` + `actions`, plus `click` /
   `slash` / `turnInto` only where they exist), and add one line
   to `elements/index.ts`. Do not add per-element branches to the
   block menu or table handles — if a surface cannot render the
   element from the definition, extend the generic renderer.
4. **Inventory + tests**: add/update the inventory entry and the
   action snapshot; add operation tests (actions are
   transactions, so they test without a DOM).
