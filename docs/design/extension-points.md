# Element extension points: a selection-driven framework

How a block/inline element declares what it can do, so every
toolbar and menu is generated from one descriptor instead of being
hand-written per surface. Paths are relative to
`crates/mica-web/src/components/tiptap/` unless noted.

**Status.** Landed: children descriptors + generic action renderer
(step 4), element inventory + completeness snapshot (step 5), and
Callout fully migrated as the exemplar descriptor. Designed, not
yet landed: the unified Selection model and registry skeleton
(step 1), turn-into/slash generation (step 2), inline click-policy
executor (step 3). Anything below marked *target* is the design
those steps implement; the landed pieces already use the final
descriptor/action shapes so they slot in unchanged.

## Core idea

```text
pointer / keyboard / touch
        │  (gestures only change the selection)
        ▼
┌──────────────────┐   derive    ┌────────────────────┐
│ ProseMirror      │ ──────────▶ │ ElementSelection   │
│ selection + doc  │             │ (unified model)    │
└──────────────────┘             └─────────┬──────────┘
        ▲                                  │ descriptor.actions(selection)
        │ one transaction                  ▼
        │                        ┌────────────────────┐
        └─────────────────────── │ ElementAction[]    │
              action.run()       └─────────┬──────────┘
                                           │ one renderer,
                                           │ presentation per surface
                    ┌──────────┬───────────┼───────────┬──────────┐
                    ▼          ▼           ▼           ▼          ▼
               floating    bubble     mobile bar   right-click  handle
               toolbar     menu       / panel      / More       menu
```

Three rules make this work:

1. **Clicks only change the selection.** A click, tap, drag, or
   keypress never directly opens a menu, popover, or editor, and
   never edits the document. It transitions the selection (state
   machine below); everything visible is then a function of the
   new selection. The one exception is an explicit *activate*
   (Mod+click a link, click in reading mode), which is a command,
   not a selection gesture.
2. **The toolbar is a function of the selection.**
   `actions = descriptor.actions(selection)` plus generic actions;
   desktop toolbar, mobile bar, right-click menu, More dropdown,
   and handle menus render the *same* action list (same ids, same
   order), differing only in presentation and in how many
   `primary` actions fit before the rest overflow into More. No
   surface contains `node.type.name === "table"` branches.
3. **Data-driven.** An action dispatches one ProseMirror
   transaction that edits document data; the view, the selection,
   and therefore the toolbar re-render from the new state. Dragging
   computes a drop target from geometry (read-only measurement),
   paints an indicator overlay, and dispatches the move once on
   drop — DOM nodes are never moved or restyled to simulate an
   edit. A no-op (own-boundary drop, edge move) dispatches nothing
   and leaves the undo stack alone. Captured refs are revalidated
   against the current document before acting; a stale ref aborts
   instead of editing whatever now sits at the old position.

## Governing principle: official parsing, own display/behaviour

> 底层解析用官方的，显示和行为自己写；其他扩展也这样。

- **Data / parsing layer — official Tiptap extensions.** Schema,
  Markdown tokenizer/parser, and serializer come from the stock
  `@tiptap/extension-*` packages. Mica may wrap an official
  extension only to fix round-trip defects (e.g.
  `extensions/lists.tsx`); a wrapper must not grow behaviour.
- **Display — own.** NodeViews for rendered elements (code, math,
  image, wiki embed, callout, TOC, link card), plus overlays,
  handles, and toolbars for elements whose DOM is stock semantic
  HTML (list items, table rows/columns). Custom rendering is an
  own NodeView/overlay, never a fork of an official view.
- **Behaviour — own, declared in the descriptor.** Actions, click
  policy, inline editor, turn-into, slash entry, and children
  operations are declared per element (below) and executed by the
  generic selection/toolbar machinery.
- **Official has no equivalent — only then write the node** (wiki
  link/embed, callout, TOC, link card, tag). Even then the data
  layer stays minimal (schema + tokenizer + serializer) and
  display/behaviour go through the descriptor like everything else.
  Callout is the worked example below.

## Unified Selection model *(target, step 1)*

One discriminated union derived from the ProseMirror selection and
document — the single input to every descriptor:

```ts
type ElementSelection =
  | { kind: "none" }
  | { kind: "cursor"; block: BlockRef; pos: number; ancestors: NodeRef[] }
  | { kind: "text-range"; from: number; to: number; blocks: BlockRef[]; marks: string[] }
  | { kind: "block"; block: BlockRef }
  | { kind: "multi-block"; blocks: BlockRef[] }
  | { kind: "inline-atom"; node: PMNode; pos: number; block: BlockRef }
  | { kind: "child"; parent: BlockRef; child: ChildRef };
  // ChildRef: list item | table row | table column | table cell range
```

Derivation from PM state (pure function, unit-testable without a
DOM):

| PM selection | ElementSelection |
|---|---|
| blurred / no editor focus, nothing selected | `none` |
| `TextSelection`, empty, in plain text | `cursor` |
| `TextSelection`, empty, inside a list item / table cell | `child` (with `cursor` pos retained) |
| `TextSelection`, non-empty | `text-range` |
| `NodeSelection` on a block atom (image, divider, math…) | `block` |
| `NodeSelection` on an inline atom (wiki link, inline math…) | `inline-atom` |
| `NodeRangeSelection`, one / many blocks | `block` / `multi-block` |
| `CellSelection` | `child` (table cell range) |

`child` is a refinement, not a replacement: the selection still
carries its cursor/block context, so action composition is
layered — generic block actions + the block element's actions +
its children actions (+ mark actions for `text-range`). Each
descriptor's `actions(selection)` decides visibility/disabled by
selection kind; it never re-derives "where am I" from raw PM state.

### State machine

Gestures transition the selection; surfaces follow. Click policy
is per-descriptor data (`click: "edit-first" | "two-stage" |
"activate" | "none"`), executed by one transition function:

```mermaid
stateDiagram-v2
    [*] --> none
    none --> cursor: click text / focus
    none --> block: click rendered block (two-stage) / grip click
    cursor --> text_range: shift-click / drag select
    cursor --> child: click into list item / table cell
    cursor --> inline_atom: click wiki link / inline math (edit-first: cursor in source; two-stage: atom first)
    block --> cursor: second click / Enter / double-click
    block --> multi_block: shift+grip / marquee / Mod+A
    multi_block --> block: click one block's grip
    inline_atom --> cursor: second click / Enter (opens inline editor as selection function)
    text_range --> cursor: click / arrow key
    child --> cursor: click out of the child
    block --> none: Escape / click empty area
    multi_block --> none: Escape
    inline_atom --> none: Escape
    cursor --> none: blur (reading mode)
```

Transition rules that replace today's per-element click handlers:

- **edit-first** (wiki link, tag, external link): click →
  `cursor` in the source (or `inline-atom` with its editor
  popover shown, because the popover is a function of that
  selection); Mod+click / reading-mode click → activate (open).
- **two-stage** (formula, mermaid, image, embed): first click →
  `block`/`inline-atom` (toolbar appears, keyboard stays down on
  mobile); second click or Enter → `cursor` (editing).
- **Right-click / long-press**: first transition the selection to
  the clicked target (`block`, `child`, or preserved
  `text-range`/`multi-block` if the point is inside it — today's
  `ensureMenuSelection`, generalised), *then* render
  `actions(selection)` as the context menu. The menu can therefore
  never act on a different element than the one selected.
- **Drag** (grip, list-item handle, table row/column handle):
  selection is captured at drag start, geometry computes the drop
  target during the gesture, and drop dispatches one transaction;
  the resulting selection is the moved element. Escape cancels
  with the document untouched.
- **Mobile** uses the identical transitions and action list; only
  presentation differs (bar/panel instead of floating toolbar,
  bottom sheet instead of context menu) and two-stage keeps the
  keyboard down until the `cursor` state.

## Descriptor shape

One descriptor per element kind — a list descriptor covers three
PM nodes, mermaid is a `codeBlock` variant via `match`, heading
levels are one descriptor. The registry is a static, type-checked
array: no plugin system, no dynamic loading. Cross-cutting state
(language, theme, toast) never enters the context; components
consume it directly (standing rule).

```ts
type ElementAction = {
  id: string;                          // stable, snapshot-tested
  label: { zh: string; en: string };
  icon: LucideIcon;
  shortcut?: string;
  group: "primary" | "kind" | "more";  // toolbar fits primary, rest overflow
  danger?: boolean;
  separatorBefore?: boolean;
  disabled?: boolean;
  run: () => void;                     // one document transaction
  submenu?: ElementAction[];
};

interface ElementExtension {
  id: string;
  kind: "block" | "inline";
  nodeNames: string[];
  match?: (selection: ElementSelection) => boolean;
  label: { zh: string; en: string };
  icon: LucideIcon;
  tiptap: (hostRef) => Extension | Node | Mark;  // official; own only if none exists
  actions?: (ctx: ElementActionContext) => ElementAction[];
  click?: ClickPolicy;                 // selection transitions, above
  editor?: { kind: "source" | "popover" | "dialog"; component: … };
  turnInto?: { id: string; label; icon; insert: (ctx) => boolean };
  slash?: { id: string; group; label; description; keywords };
  children?: ChildrenDescriptor;       // sub-elements, below
}
```

`ElementActionContext` carries the editor, the unified selection,
and the surface — surfaces may affect grouping/presentation, never
which actions exist. Generic block actions (copy/cut/paste/
duplicate/move/turn-into/insert below/source edit/delete) come
from the renderer, not each descriptor.

### One renderer, many presentations

`menus/element-actions.tsx` (`ElementActionItems`, landed) renders
an `ElementAction[]` into the official shadcn Dropdown or Context
primitives — separators, submenus, danger, disabled, shortcuts.
Step 1 extends the same renderer to the floating toolbar, bubble
menu, and mobile bar/panel: each presentation is a thin shell that
asks for `actions(selection)`, shows the `primary` group inline,
and folds the rest into More. Adding a surface never adds action
definitions; adding an element never touches a surface.

## Worked example: Callout (fully migrated)

Callout is the exemplar of a self-written parsing extension,
migrated end-to-end in `registry/callout.ts`:

- **Data layer (own, minimal)** — no official extension models
  GitHub `[!NOTE]` callouts; stock blockquote would parse the
  header as text and lose kind/title on round-trip. So
  `extensions/callout.tsx` owns exactly: schema attrs
  (`kind/title/emoji/inlineBody`), the block tokenizer, and the
  serializer. Nothing else lives there except display.
- **Display (own)** — the NodeView in the same file: type/emoji
  picker, title input with its format menu, body content. It
  writes attrs via transactions (`updateAttributes`); it contains
  no menu/toolbar logic for other surfaces.
- **Behaviour (descriptor)** — `calloutExtension` declares
  `nodeNames`, label/icon, `click: "none"` (text block: click →
  `cursor`), `tiptap: (hostRef) => makeCallout(hostRef)` (consumed
  by `build.ts`), `actions()` (set-type submenu, clear-emoji —
  rendered in the block menu by the generic renderer),
  `turnInto` (the TURN_INTO list entry is derived from it), and
  `slash` metadata (pinned to `lib/slash.ts` by test until step 2
  generates the slash list from descriptors).
- **Inventory** — its entry carries `descriptor: "callout"` and
  the action ids, snapshot-tested like every element.

## Children: sub-element operations (landed, step 4)

Composite elements declare sub-element capability in
`registry/children.ts`, in final descriptor field names:

```ts
type ChildrenDescriptor = {
  id: string;
  nodeNames: string[];        // bulletList/orderedList/taskList, table
  childNodeNames: string[];   // listItem/taskItem, tableRow/tableCell/tableHeader
  draggable: boolean;
  actions: (ctx: ElementActionContext) => ElementAction[];
};
```

- **List**: add item, move up/down, indent, outdent, ordered
  start, delete item — one action list for the block menu; the
  hover/caret item tools (`overlays.tsx`) add a drag handle whose
  drop dispatches `moveListItemToBoundary` once. Nested safety: an
  item reorders only **within its own parent list**, whole subtree
  as data; menu resolution targets the nested item under the
  point. In selection terms these are the `child` actions.
- **Table**: insert/duplicate/clear/move/delete row and column,
  alignment submenu. One descriptor, three presentations via
  `ctx.axis`: whole-table menu (`both`, move included as the
  non-drag path), row handle, column handle (move omitted —
  dragging the handle reorders, AFFiNE T8/T10).

## Completeness inventory (landed, step 5)

`registry/inventory.ts`: every PM node and mark type appears in
exactly one entry with kind, click policy, children/descriptor
links, and action ids (children/callout ids imported from the
descriptors, so they cannot drift). The completeness test asserts
the inventory covers the live schema exactly and snapshots
per-element action ids literally — adding a node, mark, or action
fails until the inventory and snapshot are updated deliberately.
When step 1 lands, the inventory is derived from the registry;
the snapshot stays the contract.

## Adding a new element (extension method)

1. **Data**: prefer the official extension; wrap only for
   round-trip fixes. Write an own node only if no official
   equivalent exists, and keep it to schema + tokenizer +
   serializer (Callout is the template).
2. **Display**: own NodeView/overlay; write attrs/content only via
   transactions.
3. **Descriptor**: one entry declaring label/icon, `tiptap`,
   `click` policy, `actions(selection)`, `turnInto`, `slash`,
   `children` as applicable. Do not add branches to any menu,
   toolbar, slash, or click handler — if a surface cannot render
   your element from the descriptor, extend the generic renderer.
4. **Selection**: if the element needs a new selection kind or
   transition, extend the unified model and state machine here
   first; element-local click handling is not an option.
5. **Inventory + tests**: add the inventory entry, update the
   action snapshot, add round-trip and operation tests (actions
   are transactions, so they test without a DOM).

## Migration order

1. Unified Selection model + registry skeleton + one toolbar
   renderer for all surfaces; existing menu branches become
   descriptor actions. (Children/callout descriptors and
   `ElementActionItems` already use the final shapes.)
2. Turn-into + slash generated from descriptors; delete the
   hand-maintained lists.
3. Inline unification: click policies become selection
   transitions; wiki link / tag / external link share an
   inline-editor shell shown as a function of `inline-atom`.
4. **Children capabilities** — landed.
5. **Completeness test** — landed. Callout migrated ahead of
   steps 1-3 as the exemplar.
