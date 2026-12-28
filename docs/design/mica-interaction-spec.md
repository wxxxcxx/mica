# Mica editor interaction spec

Status document for the AFFiNE-inspired interaction layer merged
2026-12-28 (block selection, mobile tap model, long-press drag,
mobile toolbar panel). Every transition below is evidenced in code;
the Evidence column names the file and function that implements it.
Anything not listed here is not claimed.

Paths are relative to `crates/mica-web/src/` unless noted.

## States

The editor has one ProseMirror selection at all times; the
interaction states are readings of that selection plus focus,
keyboard and gesture state:

| State | Meaning | Selection / focus |
|---|---|---|
| `TextEdit` | Caret or text selection inside a text block | `TextSelection`, focused |
| `BlockSelected` | One or more top-level blocks selected as units | `NodeRangeSelection` (official `@tiptap/extension-node-range`) |
| `RenderedSelected` | A rendered block (image, embed, math, mermaid, divider, attachment, link card, TOC) selected as a unit | `NodeSelection` on a rendered node type |
| `Cleared` | No visible selection; caret parked next to the block, editor blurred | collapsed `TextSelection`, blurred |
| `MenuOpen` | Block menu (context menu / floating-toolbar More) open over a block | before opening, `blockops.ts` `ensureMenuSelection` first locates the caret at the click/press point, unless an existing text selection covering that point or a block range covering the block is preserved; atom blocks are left untouched, so the selection may stay elsewhere |
| `Lifted` (mobile) | Long-press lifted a block; clone overlay floats, drop indicator may show | editor blurred, click suppressed |
| `PanelOpen` (mobile) | Tool panel swapped with the keyboard at keyboard height | selection preserved, `inputmode="none"`, focus kept |

`selectionSuppressesKeyboard` (`components/tiptap/tapmodel.ts`) is
true exactly in `BlockSelected` and `RenderedSelected`; those states
keep `inputmode="none"` on phones so focus and toolbars stay while
the on-screen keyboard stays down.

## Desktop transitions

| Current | Action | Condition | Next | Side effects | Evidence |
|---|---|---|---|---|---|
| TextEdit | Escape | caret/selection in a block | BlockSelected (that top-level block) | floating block toolbar appears; focus kept | `keymap.ts` `BlockKeys.Escape` → `selection.ts` `escapeBlockSelection` |
| BlockSelected | Escape | — | Cleared | caret parked at first selected block, blur, toolbar gone; no multi→single step | `selection.ts` `escapeBlockSelection`, `clearBlockSelection` |
| BlockSelected | ArrowUp/Down | neighbour block exists | BlockSelected (neighbour; multi-range collapses to block beyond range) | focus kept | `keymap.ts` `ArrowUp/Down` → `selection.ts` `stepBlockSelection` |
| BlockSelected | ArrowUp/Down | at document edge | BlockSelected (unchanged) | key swallowed, no stray caret | `selection.ts` `stepBlockSelection` |
| BlockSelected | Shift+ArrowUp/Down | — | BlockSelected (range extended/shrunk from anchor) | anchor end preserved | `keymap.ts` `Shift-Arrow*` → `selection.ts` `shiftBlockRangeSelection` |
| BlockSelected | Enter | last selected block is text (paragraph/heading/list/quote/callout/code; image-only paragraph is not text) | TextEdit | caret at end of last text descendant | `selection.ts` `enterBlockSelection`, `blockSelectionEnterKind` |
| BlockSelected | Enter | last selected block is non-text (image, math, mermaid, divider, table, TOC, link card, embed) | TextEdit | fresh empty paragraph inserted below, caret in it | `selection.ts` `enterBlockSelection` |
| RenderedSelected | Enter | node is textblock / inline atom / block atom | TextEdit | caret inside / past atom / in new paragraph below respectively; a mermaid preview (a `codeBlock` textblock) enters source editing with the caret inside the code | `keymap.ts` `handleNodeSelectionEnter` |
| BlockSelected | Delete / Backspace | — | TextEdit (caret near deletion) | blocks deleted as own undo event | `keymap.ts` `Delete/Backspace` → `selection.ts` `deleteSelectedBlocks` |
| BlockSelected | Mod-d | — | BlockSelected (the copies) | duplicated below | `keymap.ts` `Mod-d` → `selection.ts` `duplicateSelectedBlocks` |
| BlockSelected | Mod-Shift+ArrowUp/Down | neighbour exists | BlockSelected (moved range) | blocks swapped with neighbour | `keymap.ts` → `selection.ts` `moveSelectedBlocks` |
| TextEdit | Mod-a | text not fully selected in a non-empty textblock | TextEdit (block text selected) | — | `keymap.ts` `Mod-a` |
| TextEdit | Mod-a | block text already fully selected (or empty block) | BlockSelected (current block) | — | `keymap.ts` `Mod-a` → `selection.ts` `selectBlockRange` |
| BlockSelected / RenderedSelected | Mod-a | not covering whole doc | BlockSelected (all blocks) | — | `keymap.ts` `Mod-a` → `selection.ts` `setBlockRangeSelection` |
| BlockSelected | Mod-a | covers whole doc | TextEdit (select-all) | native select-all | `keymap.ts` `Mod-a` |
| TextEdit / Cleared | grip click | travel ≤ 6px (keyboard click always counts) | BlockSelected (hovered/current block) | menu does **not** open; operations live on floating toolbar, full menu under its More button and right-click | `TiptapEditor.tsx` grip `onClick` |
| BlockSelected | grip click on the already-selected single block | — | Cleared | toggle off | `TiptapEditor.tsx` grip `onClick` → `selection.ts` `clearBlockSelection` |
| any | grip drag | HTML5 drag from grip | (drop) BlockSelected at new position | Alt+drag copies instead of moving | `TiptapEditor.tsx` `onDragStart/onDragEnd`, DragHandle |
| any | `+` handle click | Alt = above, plain = below | TextEdit | empty paragraph inserted directly, **no menu**; typing `/` in it opens slash menu | `TiptapEditor.tsx` plus `onClick` → `blockops.ts` `insertParagraphAfter` |
| BlockSelected | pointerdown outside editor wrap | target not in Radix menu/dialog portal | Cleared | floating toolbar gone | `menus.tsx` `BlockSelectionToolbar` effect |
| TextEdit | right-click | — | MenuOpen | caret located from click point first (`ensureMenuSelection`; covering text/block selection preserved, atom block untouched) | `TiptapEditor.tsx` `onContextMenu`, `ContextMenu`; `blockops.ts` `ensureMenuSelection` |
| RenderedSelected (block math) | click | math is two-stage on every pointer | edit (math editor opens) | desktop keeps old behaviour for other rendered types (`default`) | `tapmodel.ts` `decideTap`; `extensions.tsx` math view |
| TextEdit | click rendered block (non-math) | desktop pointer | default ProseMirror behaviour | no two-stage on desktop | `tapmodel.ts` `decideTap` |

## Mobile transitions

Phone viewport: `(max-width: 767px), (max-height: 500px) and
(pointer: coarse)` (`menus.tsx` `MOBILE_TOOLBAR_QUERY`, duplicated
as `tapmodel.ts` `MOBILE_TAP_QUERY`; must match the
`.mica-mobile-toolbar` media query in `tiptap.scss`). The drag
handle is `display:none` on phones (`tiptap.scss`); reorder is
long-press drag, insert lives in the mobile toolbar, the block menu
opens on stationary long-press release.

### Tap model

| Current | Action | Condition | Next | Side effects | Evidence |
|---|---|---|---|---|---|
| any | tap text/heading/list/quote/callout/code/table cell | — | TextEdit | single tap edits; `inputmode` cleared at pointerdown so keyboard rises on the same tap | `tapmodel.ts` plugin `pointerdown` → `allowKeyboard` |
| any | first tap on image / note embed (preview loaded) / block math / mermaid / divider / attachment / link card | touch pointer, not already selected at pointerdown (block math is two-stage on mouse too; a narrow-window mouse click on other rendered blocks is `default`, not this row) | RenderedSelected | `NodeSelection`; `inputmode="none"` set before focus; if keyboard was up, blur+refocus dismisses it; mobile toolbar shows the context bar, chip 公式/Math for block math, 代码/Code for mermaid, 选区/Sel otherwise | `tapmodel.ts` `decideTap`, `useTapTracker`, `selectRenderedNode`; callers in `extensions.tsx`, `codeview.tsx` (mermaid), divider in `tapmodel.ts` plugin `click`; chip: `menus.tsx` `selectionContextKind` |
| any | tap on PDF / video / audio wiki embed | — | (no tap-model transition) | no tap handler on these branches; the tap goes to the media element's default behaviour (PDF iframe, video/audio controls), no first-select/second-edit model | `extensions.tsx` `WikiEmbedMedia` pdf/video/audio branches |
| any | tap on note embed before its preview loads | preview not yet loaded, fallback button shown | note opens | first tap opens the note directly; the two-stage rows above/below apply only once the preview has loaded | `extensions.tsx` `WikiEmbedMedia` fallback button |
| any | tap on a TOC entry | — | TextEdit (at that heading) | caret moves into the heading and it scrolls into view; TOC is not in the two-stage tap model — no first-select/second-edit claim for it | `extensions.tsx` `TocView` |
| RenderedSelected | second tap on same rendered block (image / note embed with preview loaded / block math / mermaid / attachment / link card) | touch pointer (block math: any pointer), was selected at pointerdown | edit UI for that block | image → caption input; math → math editor; mermaid → source editing, caret at end of code, keyboard allowed (`enterSource`); link card → URL editor; attachment → download; note embed → open. PDF/video/audio embeds and TOC have no second-tap edit model (rows above) | `extensions.tsx` image/embed/link-card views, math view; `codeview.tsx` `enterSource` |
| RenderedSelected | second tap on divider | touch pointer, was selected at pointerdown | RenderedSelected (unchanged) | re-selects the divider; there is no divider edit UI | `tapmodel.ts` plugin `click` → `selectRenderedNode` |
| RenderedSelected / BlockSelected | tap blank editor surface or outside document | target not interactive/overlay | Cleared | caret parked beside block, blur, no keyboard, no toolbar | `tapmodel.ts` `clearRenderedSelection`, plugin `mousedown` + document `click` |
| BlockSelected / RenderedSelected | any transaction | phone viewport | (unchanged) | `inputmode="none"` re-synced; cleared when selection becomes text — unless the tool panel owns it (below) | `tapmodel.ts` plugin `syncInputMode` |
| TextEdit | double-tap word | completes before 350ms hold | TextEdit (word selected) | native selection untouched; Aa sub-bar auto-shows | `longpress.ts` contract; `menus.tsx` `mobileBarMode` |

### Long-press drag

Pure machine in `longpress.ts` (`longPressTransition`); side
effects in `TiptapEditor.tsx` (`feedGesture`, `liftBlock`,
`updateTouchDrag`, `endTouchDrag`). Only presses on document
content arm it — overlays and interactive elements keep their own
gestures, and a press inside an existing text selection never arms
(`TiptapEditor.tsx` wrap `onPointerDown`).

| Current | Action | Condition | Next | Side effects | Evidence |
|---|---|---|---|---|---|
| idle | touch down on block content | editable, no live drag/selection at point | pending | block captured at press time; 350ms timer starts | `longpress.ts` `LONG_PRESS_MS`; `TiptapEditor.tsx` `onPointerDown` |
| pending | move > 10px before hold | — | idle | scroll wins, gesture cancelled; the editor selection is untouched and stays in its pre-press state (not Cleared) | `longpress.ts` `MOVE_CANCEL_PX` |
| pending | release before hold | — | idle | nothing reported; caret/double-tap stay native | `longpress.ts` pending `up` |
| pending | hold 350ms still | jitter ≤ 10px | Lifted | clone overlay floats (original stays as placeholder), editor blurred, native selection cleared, click/contextmenu suppressed, vibration 10ms, edge auto-scroll armed | `longpress.ts` timer; `TiptapEditor.tsx` `liftBlock` |
| Lifted | move > 10px from start | — | Lifted (dragging) | clone tracks finger, drop indicator at target boundary, scroll suppressed | `longpress.ts` `DRAG_START_PX`; `TiptapEditor.tsx` `updateTouchDrag` |
| Lifted (dragging) | release | — | idle; BlockSelected (moved block, focused) when the drop commits | drop commits reorder at indicator boundary and selects the moved block focused (`inputmode="none"` already set, so no keyboard); own-boundary drop is a no-op and keeps the prior selection, still blurred from the lift; trailing click/contextmenu suppressed ~500ms | `longpress.ts` lifted `up`; `TiptapEditor.tsx` `feedGesture` `drop`; `blockops.ts` `moveBlockToBoundary` → `selectBlock` |
| Lifted (unmoved) | release | travel ≤ 10px | MenuOpen | stationary long-press opens block menu at press point | `longpress.ts` lifted `up` → `menu`; `TiptapEditor.tsx` `openBlockMenuAt` |
| Lifted | Escape, pointercancel, second finger | — | idle | cancel without committing; clone/indicator removed; selection unchanged, editor stays blurred (not Cleared) | `longpress.ts` `escape/cancel/down`; `TiptapEditor.tsx` Escape handler |
| pending | pointercancel, second finger | — | idle | gesture cancelled before lift; selection untouched | `longpress.ts` `cancel/down` |
| pending | Escape | — | pending (unchanged) | **known defect**: Escape does not cancel a pending press — the handler only acts once lifted (or during a grip touch drag), so the 350ms timer still lifts; the `longpress.ts` machine has a pending+escape branch but the caller never feeds it | `TiptapEditor.tsx` Escape handler (`phase === "lifted"` check); `longpress.ts` `longPressTransition` |
| Lifted | native contextmenu (Radix 700ms timer / word-select) | while lifted or < 500ms after | Lifted (unchanged) | vetoed; menu only from stationary release or desktop right-click | `TiptapEditor.tsx` `onContextMenuCapture`, `ContextMenu onOpenChange` |

### Toolbar, sub-bars and panel swap

Bar positioning and keyboard measurement: `lib/keyboardBar.ts`
(`useKeyboardBar`, `keyboardHeight`, `panelHeightFor`,
`swapPanelTranslateY`). The bar is anchored to the layout-viewport
top and translated so its bottom edge sits on the visual
viewport's bottom edge; `innerHeight` never enters positioning
math.

| Current | Action | Condition | Next | Side effects | Evidence |
|---|---|---|---|---|---|
| TextEdit, collapsed caret | — | not in table | main bar | insert entry, heading/quote/list and indent transforms, undo/redo, duplicate/delete, source, more entry, keyboard-toggle; **no turn entry on the main bar** | `menus.tsx` `MobileToolbar` main mode; `mobileBarMode` → `main` |
| TextEdit, markable selection | select text | selection can carry marks | Aa sub-bar | Aa chip shown; format actions keep selection; the turn (turn-into) panel entry lives only on this sub-bar | `menus.tsx` `MobileToolbar` aa mode (`openPanel("turn")`); `mobileBarMode` → `aa` |
| TextEdit | selection in code/math/cross-block, or rendered/block selection | non-empty, not markable | context bar | never inline format; chip 代码/Code (code), 公式/Math (math) or 选区/Sel (otherwise); undo/redo, duplicate, delete and the more entry only (code context additionally shows symbol keys) — no insert or turn entry | `menus.tsx` `MobileToolbar` context mode; `mobileBarMode` → `context`, `selectionContextKind` |
| TextEdit, collapsed caret in table cell | — | in table | table bar | table actions leading, then undo/redo and source; no insert/turn/more entry in the row — the more panel opens via the keyboard-toggle; markable selection in cell is Aa with table actions leading | `menus.tsx` `MobileToolbar` table mode + keyboard-toggle; `mobileBarMode` → `table` |
| main / Aa / context / table bar | tap an available panel entry: insert (main only), turn (Aa only), more (main/context), or keyboard-toggle (any bar; the table bar's only route to the more panel) | panel not open (or different panel) | PanelOpen | panel height = last measured keyboard height, frozen at open (330px default before any measurement); `inputmode="none"` + ownership flag `data-mica-keyboard-panel`; focus and selection kept; bar row does not move across the swap (panel pins to no-keyboard bottom, revealed as keyboard slides away) | `menus.tsx` `MobileToolbar.openPanel/hideKeyboard`; `lib/keyboardBar.ts` `panelHeightFor`, `swapPanelTranslateY`, `DEFAULT_PANEL_HEIGHT` |
| PanelOpen | tap same panel entry again | — | bar (keyboard returns) | `inputmode` restored to pre-panel value, editor refocused, selection exactly as before | `menus.tsx` `openPanel` toggle → `closePanel(true)`, `restoreKeyboard` |
| PanelOpen | tap back into editor text | — | TextEdit (keyboard returns) | panel closes on editor pointerdown; same tap places caret and raises keyboard | `menus.tsx` `onEditorPointerDown` |
| PanelOpen | choose insert/turn action | — | bar (keyboard returns) | action applied, panel closed, inputmode restored | `menus.tsx` panel item handlers |
| PanelOpen | editor blur (tap outside) | — | Cleared-ish (bar unmounts) | panel must not outlive editing session; inputmode not left as `none` | `menus.tsx` `onBlur` → `closePanel(false)` |
| PanelOpen | any transaction | — | PanelOpen (unchanged) | tap-model sync must not clear panel-owned `inputmode="none"` | `tapmodel.ts` `syncInputMode` ownership check; `menus.tsx` `hideKeyboard` |
| keyboard open | visual viewport resize / selection change | caret under keyboard+bar | (unchanged) | scroll container nudged just enough to clear bar (incl. open panel height); never on scroll | `menus.tsx` `scrollCaretIntoView` |
| any | keyboard opens/closes | shrink below per-width baseline > 80px, or bottom inset > 160px | bar hugs keyboard top / screen bottom | measured height remembered for panel swap; omnibox alone does not count as keyboard | `lib/keyboardBar.ts` `isKeyboardOpen`, `keyboardHeight`, `useKeyboardBar` |

## State diagrams

Desktop:

```mermaid
stateDiagram-v2
    [*] --> TextEdit
    TextEdit --> BlockSelected: Escape / grip click / Mod-a (text already selected)
    BlockSelected --> Cleared: Escape / re-click grip / click outside
    BlockSelected --> BlockSelected: Arrow / Shift+Arrow / Mod-d / Mod-Shift+Arrow
    BlockSelected --> TextEdit: Enter (text block: caret at end; non-text: new paragraph below)
    BlockSelected --> TextEdit: Delete/Backspace
    RenderedSelected --> TextEdit: Enter (mermaid: into source)
    TextEdit --> MenuOpen: right-click
    Cleared --> TextEdit: click text
    Cleared --> BlockSelected: grip click
```

Mobile:

```mermaid
stateDiagram-v2
    state "Prior selection retained" as Retained
    [*] --> Cleared
    Cleared --> TextEdit: tap text (keyboard rises)
    Cleared --> RenderedSelected: first tap rendered block (inputmode=none)
    TextEdit --> RenderedSelected: first tap rendered block
    RenderedSelected --> EditUI: second tap (caption / math / mermaid source / URL / open; divider re-selects)
    RenderedSelected --> Cleared: tap blank / outside
    TextEdit --> PanelOpen: tap panel entry (insert/more on main, turn on Aa, more via keyboard-toggle; panel = keyboard height)
    PanelOpen --> TextEdit: re-tap entry / tap text / choose action
    TextEdit --> Pending: touch down on block
    Pending --> TextEdit: release < 350ms (native tap)
    Pending --> Retained: move > 10px (scroll; selection kept, back to pre-press state)
    Pending --> Lifted: hold 350ms
    Lifted --> MenuOpen: release unmoved
    Lifted --> BlockSelected: drag + release, drop commits (moved block selected, focused)
    Lifted --> Retained: Escape / cancel / 2nd finger, or own-boundary drop (selection unchanged, blurred only)
```

## Turn into and external links (P2, 2026-12-28)

Turn-into targets, identical in the block menu, floating block
toolbar, slash `/turn …` entries and the mobile turn panel
(`menus.tsx` `TURN_INTO`): Paragraph, Heading 1-6, Bulleted /
Numbered / To-do list, Quote, Callout, Code block, Equation,
Divider, Table. Slash insert and the mobile insert panel likewise
offer Heading 4-6 (`lib/slash.ts` `SLASH_ITEMS`; callout/quote
contexts allow them, table cells do not). Conversion semantics
(`blockops.ts` `turnIntoNodes`):

| Target | Semantics |
|---|---|
| Heading 4-6 | Single-line text blocks only, like H1-H3 |
| Equation | Plain-text lines become the LaTeX source (paragraph / simple list / quote / callout / code); inline atoms (wiki link, image) refuse rather than drop |
| Divider | **Empty blocks only** — a divider carries no text, so converting a non-empty block is disabled instead of discarding its text |
| Table | 2 columns, at least 2 rows; each source paragraph/line lands in the first column of its own row (inline content, marks and atoms preserved), second column empty. One paragraph → 2x2 with the original text in the header cell |
| (source) Equation | LaTeX lines convert like code lines (paragraph/heading/list/quote/callout/code/table/divider-if-empty) |
| (source) Divider | Every target starts empty |
| (source) Table / TOC / link card / embed | Refused: no safe whole-block conversion |

Batch turn: with a block-range selection, the block menu, floating
toolbar and mobile context bar (turn entry appears for multi-block
selections) offer the same Turn-into list. Every convertible block
converts in **one transaction** (one undo), the resulting span
stays block-selected, and blocks that cannot convert safely are
left untouched and reported in a toast with converted/skipped
counts (`blockops.ts` `turnIntoBlocks`, `menus.tsx`
`runTurnIntoBlocks`) — never a silent half-apply, and never
all-or-nothing blocking a mostly-convertible selection.

External (Markdown) links (`menus.tsx` `LinkHoverToolbar`,
`linkhover.ts`):

| Action | Behaviour |
|---|---|
| Hover (mouse) | Floating toolbar above the link: href, Open, Copy, Edit (inline URL input, scheme-validated), Remove. Overlay only, no layout change; hides on leave/scroll |
| Plain click | Places the caret only; **never opens**, so editing link text cannot navigate away |
| Mod-click (Cmd/Ctrl) / middle click | Opens in a new tab (`noopener,noreferrer`); unsafe schemes (`javascript:` etc.) refuse with a toast |
| Touch tap | Places the caret; no hover toolbar — the mobile Aa bar edits the link |

Wiki links and link cards keep their own click behaviour and get
no hover toolbar.

## Differences from AFFiNE and trade-offs

Only differences evidenced by code comments and the merged
implementation are listed; AFFiNE behaviour beyond those comments
was not re-verified for this document.

| Area | AFFiNE (per code comments) | Mica | Why / trade-off |
|---|---|---|---|
| Block selection model | AFFiNE's own block selection (`_onEsc`, note-keymap) | ProseMirror `NodeRangeSelection` from official `@tiptap/extension-node-range` | Composes with click/typing/undo/drag-handle semantics; no parallel selection state to keep in sync (`selection.ts` header) |
| Grip click | selects block (`_clickHandler`); re-click clears | same | Menu moved to floating toolbar More + right-click; one less menu pop per selection |
| `+` handle | inserts empty paragraph directly, never a menu | same (Alt+click inserts above) | Block type choice stays in slash menu |
| Escape / Enter | two-stage Escape; Enter splits text vs non-text | same split, incl. image-only paragraph = non-text, table = non-text | Table has no AFFiNE note-Enter; Mica cell editing stays click/Tab (`selection.ts` `blockSelectionEnterKind`) |
| Rendered-block tap | select first, edit on second tap | same on touch; desktop only block math is two-stage | Desktop mouse keeps direct manipulation (`tapmodel.ts` `decideTap`) |
| Keyboard suppression | native layer can hide keyboard while keeping focus | pure-web fallback: `inputmode="none"` + blur/refocus when keyboard already up | No native shell; attribute flip alone does not reliably dismiss an open keyboard (`tapmodel.ts` `selectRenderedNode`) |
| Panel height | `staticHeight` default | measured keyboard height, 330px default before measurement, frozen at open | Toolbar row must not move across the swap (`lib/keyboardBar.ts`) |
| Mobile reorder | — (not evidenced) | long-press lift + clone overlay; grip hidden on phones | HTML5 drag never fires for touch; clone (not the block DOM) avoids ProseMirror DOM-observer reverts (`TiptapEditor.tsx` `liftBlock`) |
| Stationary long-press | — | opens block menu (preserves pre-existing Mica behaviour) | Grip hidden, so menu needs a touch entry |
| Link click | opens on plain click (per gap audit B3) | plain click places caret; Mod/middle click or hover Open opens | Editing-first: a click on link text can never lose the editing position; cost is one modifier (`linkhover.ts`) |
| Turn into Divider | target offered for any block | empty blocks only | Never discards text to make a rule (`blockops.ts` `dividerNode`) |
| Batch turn into | applies to the selection | convertible blocks convert, others kept + counted in a toast | Mixed selections stay usable without silent loss (`turnIntoBlocks`) |
| Data model | AFFiNE block store | plain Markdown files remain the only source of truth | Project invariant; every state above is view/selection state only |

## Verification status

- Unit tests: 346 passing (`bun test tests` in
  `crates/mica-web`, incl. 14 new turn-into/link tests in
  `tests/tiptap-p2-turn-link.test.ts`), typecheck clean
  (2026-12-28, P2 turn/link branch). Production build was
  OOM-killed in the shared VM during this branch's verification;
  headless checks ran against the Vite dev server instead.
- Headless Chromium (mock API, production `dist`): desktop
  Escape→block-select→ArrowDown→Escape; mobile fresh-load image
  two-stage tap, long-press lift/drag/drop reorder, panel swap at
  330px fallback with `inputmode` none/restored, page reload keeps
  editor mounted. Screenshots and `results.json` under
  `~/workspace/your_files/mica-affine-test/merged/`.
- Headless Chromium (mock API, Vite dev server, P2 turn/link):
  15/15 — link hover toolbar (Open/Copy/Edit/Remove), plain click
  places caret without navigating, Mod-click opens a new tab,
  3-block batch turn to Heading 4 from the floating toolbar with
  one-undo revert, paragraph→2x2 table with original text in the
  header cell, slash menu offers Heading 4-6, mobile insert panel
  offers Heading 4-6/Equation/Divider/Table. Screenshots and
  `results.json` under `~/workspace/your_files/mica-affine-test/turn-link/`.
  That check also exposed a pre-existing defect: the floating
  toolbar's modal Radix menus locked body pointer-events, so the
  release click landed on `<html>` and closed the menu + cleared
  the block selection; both menus are now `modal={false}`, the
  triggers keep the selection on mousedown, and the turn menu
  does not steal focus back on close (Ctrl+Z reaches the editor).
- Two merge-time defects found by that check and fixed:
  panel-owned `inputmode="none"` was cleared by tap-model sync;
  `MobileToolbar` effect accessed `editor.view.dom` before mount
  and crashed the tree on reload.

## Unconfirmed / real-device checklist

- [ ] Real Android Chrome: keyboard height measurement with bottom
      omnibox shown/hidden; panel swap row stability during the
      keyboard animation; `resizes-content` vs `resizes-visual`.
- [ ] Real iOS Safari: `inputmode="none"` focus retention,
      visual-viewport pan (`offsetTop`) bar positioning, long-press
      native callout suppression. (No iOS device available yet.)
- [ ] Long-press on real touch hardware: 350ms feel vs scroll
      intent, edge auto-scroll speed, vibration, drop indicator
      accuracy with large blocks (table/code/image).
- [ ] Double-tap word selection and selection-handle dragging do
      not arm long-press; press inside existing selection.
- [ ] Desktop→mobile resize/rotation sequence: in headless, after
      desktop block-selection + resize to phone width + closing the
      outline sheet, the first image tap did not select (third tap
      did); fresh mobile load and reload both pass. Verify rotation
      on a real device before treating as a bug.
- [ ] Panel swap when keyboard was never opened (330px fallback)
      and in landscape (short keyboard, panel grid scrolls).
- [ ] Aa/context/table sub-bar switching with real selection
      handles; link row inside panel-open state.
- [ ] Grip click vs drag threshold (6px) with trackpad/mouse;
      Alt+drag copy; floating toolbar position for first/last
      block and multi-block ranges.
