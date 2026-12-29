# Mica editor interaction spec

Status document for the AFFiNE-inspired interaction layer merged
2026-12-28 (block selection, mobile tap model, long-press drag,
mobile toolbar panel, marquee block selection). Every transition below is evidenced in code;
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
| `Reading` | Page-level reading mode: body, title and properties are view-only; links still navigate | editor `editable=false`, blurred; caret/selection saved for restore on exit |

`selectionSuppressesKeyboard` (`components/tiptap/tapmodel.ts`) is
true exactly in `BlockSelected` and `RenderedSelected`; those states
keep `inputmode="none"` on phones so focus and toolbars stay while
the on-screen keyboard stays down.

## Reading mode

Page-level read/edit toggle in the editor header (official shadcn
`Toggle`, 阅读/Reading ↔ 编辑/Edit), modelled on AFFiNE's header
toggle (local `isReadOnlyMode`, separate from permission readonly;
Mica has no permission channel, so this is the only read-only
state). It is per-note session state in `EditorView`: never
persisted, reset on note switch, so opening a note always lands
editable. Reading and source mode are mutually exclusive
(`lib/readingMode.ts` `resolvePageMode`): entering source clears
reading, the toggle is disabled while source shows (guarded notes
included), and leaving source lands in editing, not back in
reading.

| Current | Action | Condition | Next | Side effects | Evidence |
|---|---|---|---|---|---|
| TextEdit / BlockSelected / RenderedSelected / Cleared | header toggle （阅读/Reading) | block editor showing | Reading | pending serialisation flushes; caret/selection saved; `editable=false`, blur (mobile keyboard drops); drag handle, floating `+`, bubble menu, block toolbar, table overlay, list-item tools and mobile keyboard toolbar hidden/unmounted; block menu vetoed (native context menu instead); title read-only, properties fieldset disabled, cover/icon editing hidden/disabled; header bar pinned so the exit stays visible | `EditorView.tsx` `readingMode`, page-actions `Toggle`; `TiptapEditor.tsx` readOnly effect + render gates; `tiptap.scss` `.mica-readonly` |
| Reading | header toggle （编辑/Edit) | — | TextEdit | `editable=true`; saved selection restored (clamped into the current doc, nearest text position if it landed in an atom) and editor refocused — on phones the keyboard rises, since switching to edit is explicit; scroll position untouched (same DOM, no remount) | `TiptapEditor.tsx` readOnly effect; `lib/readingMode.ts` `clampSelection` |
| Reading | type / task checkbox / keymap command / NodeView edit | — | Reading (unchanged) | `editable=false` stops typing; every document-changing transaction is additionally filtered at the plugin layer, so programmatic edits (checkbox, caption, callout title, math, link card, code language) cannot land; task checkbox renders disabled, callout title read-only, image tools keep fullscreen only, code head keeps wrap/copy only | `extensions/readOnlyGuard.ts` `makeReadOnlyGuard` (`filterTransaction`), NodeView `ctx.readOnly` branches; `elements/code-block/extension.tsx` |
| Reading | click wikilink / note embed / attachment / PDF-video-audio embed / image embed | — | (navigation) | opens the note / downloads / native controls own the surface (caption tap opens PDF, toggles play) / image fullscreens on first tap — no select-first stage in reading for any embed kind | `elements/wiki-link/extension.tsx` `WikiLinkView`, `elements/wiki-embed/view.tsx` via `tapmodel.ts` `decideEmbedTap` (readOnly → `activate`); `.mica-readonly .mica-embed-shield` drops the touch shield |
| Reading | click Markdown link | http(s)/mailto/tel | (new tab) | plain click follows the link (editing keeps click-to-place-caret) | `TiptapEditor.tsx` `handleClick`; `lib/readingMode.ts` `readingLinkAction` |
| Reading | click Markdown link | relative `.md` | (navigation) | opens that note via the wikilink resolver; fragments, unsafe schemes and non-note relatives stay inert | `lib/readingMode.ts` `readingLinkAction` |
| Reading | click #tag / TOC entry / link card | — | (navigation / scroll) | tag opens the `#tag` search (tag mode; desktop palette, phone search page; nested `#a/b` whole); TOC scrolls without focusing; link card body opens its URL | `elements/tag/extension.ts` `tagClickOpens`; `useNavigation.ts` `openTagSearch` |
| Reading | fold triangle | — | Reading (fold toggled) | folding is view state and stays available | `elements/toggle-heading/overlay.tsx` `FoldOverlay` (not gated) |
| Reading | source toggle / shortcut | — | Source | reading cleared; leaving source lands in editing | `EditorView.tsx` `enterSourceMode` |
| Source (incl. guarded) | header toggle | — | Source (unchanged) | toggle disabled with explanatory title; switch to blocks first | `EditorView.tsx` `canToggleReading` |
| Reading | switch note | — | TextEdit (new note) | reading resets, like AFFiNE's per-document toggle | `EditorView.tsx` note-load effect |
| Reading | external reload (conflict resolution) | — | Reading (new content) | the replacement transaction carries `EXTERNAL_RELOAD_META`, the one document change the guard lets through | `TiptapEditor.tsx` value effect; `extensions/readOnlyGuard.ts` `makeReadOnlyGuard` |

Task checkboxes are deliberately not toggleable in reading: a
check is a document edit plus autosave, and reading exists to make
mis-taps harmless (AFFiNE's read-only likewise blocks edits; its
toggle is a viewing mode, not a task surface).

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
| RenderedSelected (block math) | click | math is two-stage on every pointer | edit (math editor opens) | desktop keeps old behaviour for other rendered types (`default`) | `tapmodel.ts` `decideTap`; `elements/shared/mathView.tsx` |
| TextEdit | click rendered block (non-math) | desktop pointer | default ProseMirror behaviour | no two-stage on desktop | `tapmodel.ts` `decideTap` |
| TextEdit | paste a single URL | non-empty plain-text selection inside one text block (not code block / inline code); clipboard is exactly one http/https/mailto URL (`www.` gains `https://`, `<…>` unwraps) | TextEdit (selection unchanged) | selected text kept and given the link mark, replacing any existing href; the HTML flavour of a copied link does not shadow it; collapsed caret, cross-block/atom selections and non-URL pastes keep the existing paste paths | `paste.ts` `insertPaste` → `linkSelectionWithUrl`, `singlePastedUrl` |
| TextEdit | type opening bracket/quote ``( [ { ' " （ 【 《 〈 「 『 “ ‘ «`` | non-empty selection inside one text block, not code block / inline-code text | TextEdit (selection on inner text) | selection wrapped in the pair instead of replaced; the pair does not inherit the selection's marks; closing characters and collapsed caret type normally | `surround.ts` `surroundTransaction`, `SURROUND_PAIRS` (plugin `handleTextInput`) |
| TextEdit | type `` ` `` | as above, selection is plain text without a backtick | TextEdit (selection unchanged) | selection becomes inline code (code mark), not literal backticks, so it serialises as a code span | `surround.ts` `surroundTransaction` |
| TextEdit | type `[` with `[`/`]` already hugging the selection (i.e. `[` typed twice) | selection is plain text and a valid wiki target (no `[]\|#` or newline) | TextEdit (caret after the link) | `[选中]` converts to a `wikiLink` node `[[选中]]`; an invalid target wraps literally as `[[…]]` text instead | `surround.ts` `surroundTransaction` |
| TextEdit | Tab / Shift-Tab in code block | — | TextEdit | indent/outdent by 2 spaces: caret inserts 2 spaces, multi-line selection indents every covered line, Shift-Tab strips up to 2 leading spaces (stock handler) | `elements/code-block/extension.tsx` `makeCodeBlock` (`enableTabIndentation`, `tabSize: 2`) |
| TextEdit | Tab / Shift-Tab in list item | sink/lift possible | TextEdit | item sinks/lifts one level (stock); first item Tab / top-level Shift-Tab cannot sink/lift and is swallowed, focus stays | stock list keymap, then `keymap.ts` `TabFallbackKeys` |
| TextEdit | Tab / Shift-Tab in table cell | — | TextEdit | jump to next/previous cell (stock; last-cell Tab adds a row); first-cell Shift-Tab is swallowed, focus stays | stock table keymap, then `keymap.ts` `TabFallbackKeys` |
| TextEdit | Tab in paragraph (incl. quote/callout paragraph, multi-paragraph selection) | not already indented, not empty/image-only | TextEdit | one indent level: 2 leading spaces per touched paragraph, caret/selection stays with its text; saved as `  text` and re-parses to the same paragraph | `keymap.ts` `handleTabFallback` |
| TextEdit | Shift-Tab in indented paragraph | leading spaces present | TextEdit | removes up to 2 leading spaces per touched paragraph | `keymap.ts` `handleTabFallback` |
| TextEdit / BlockSelected / RenderedSelected | Tab / Shift-Tab anywhere else (heading, empty or already-indented paragraph, block selection) | stock Tab owners declined | unchanged | key swallowed; focus never leaves the editor (AFFiNE fallback keymap). Paragraph indent is capped at one level because 4 leading spaces would re-parse as an indented code block; headings/table cells have no leading-space Markdown form | `keymap.ts` `TabFallbackKeys` (priority 10, after stock code/list/table/menu handlers) |
| any | marquee drag from blank surface (gutter beside the column, gap between blocks, blank below the last block) | desktop viewport, mouse, primary button, no modifiers, travel > 4px | BlockSelected (every top-level block the rectangle passes over, contiguous span) | live `NodeRangeSelection` + rectangle overlay while dragging; upward drag anchors the range at its end so Shift+Arrow extends upward; edge auto-scroll extends the range past the viewport; trailing click swallowed; Delete/copy/grip-drag/floating toolbar then behave as for any block selection. A rectangle covering no block (dragged purely in a gutter) selects nothing and releasing clears | `dragselect.ts` `marqueeTransition`/`isBlankPoint`/`intersectedBlockRange`; `TiptapEditor.tsx` marquee effect; `selection.ts` `setBlockRangeSelection` `backwards` |
| BlockSelected (marquee live) | Escape mid-drag | — | selection from before the drag restored | rectangle removed; the release click is swallowed so it cannot clear the restored selection | `dragselect.ts` `marqueeTransition` cancel; `TiptapEditor.tsx` marquee effect |
| any | click blank surface (no drag) | desktop mouse | Cleared when a block/rendered selection was active; otherwise caret placed for a click in the column's blank (gap/tail), blur for a gutter click | the armed press swallows its mousedown (a native selection drag anchored in the gutter cannot be stopped later and would fight the block range), so the click meanings are replayed on release | `TiptapEditor.tsx` marquee effect click replay; `tapmodel.ts` `clearRenderedSelection` |
| TextEdit | drag starting on a block (text or rendered) | — | TextEdit (native text selection / atom drag) | marquee only arms on blank surface, never on a block rectangle, so text drags do not convert to block selection | `dragselect.ts` `isBlankPoint` |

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
| any | first tap on image / note embed / PDF-video-audio embed / TOC / block math / mermaid / divider / attachment / link card | touch pointer, not already selected at pointerdown (block math is two-stage on mouse too; a narrow-window mouse click on other rendered blocks is `default`, not this row) | RenderedSelected | `NodeSelection`; `inputmode="none"` set before focus; if keyboard was up, blur+refocus dismisses it; mobile toolbar shows the context bar, chip 公式/Math for block math, 代码/Code for mermaid, 选区/Sel otherwise | `tapmodel.ts` `decideTap`, `useTapTracker`, `selectRenderedNode`; callers in `elements/*/extension.tsx`, `elements/code-block/extension.tsx` (mermaid), divider in `tapmodel.ts` plugin `click`; chip: `menus.tsx` `selectionContextKind` |
| any | first tap on PDF / video / audio wiki embed | touch (coarse) pointer, not already selected at pointerdown | RenderedSelected | a touch shield (`.mica-embed-shield`, inert for fine pointers) covers the media while unselected, so the tap selects instead of playing or entering the PDF iframe (whose taps never reach this document); on selection the shield drops pointer-events (staying mounted, so the click target never detaches) and native controls / the PDF viewer own the surface. Desktop mouse keeps immediate controls | `elements/wiki-embed/view.tsx` `WikiEmbedMedia` media branch; `tiptap.scss` `.mica-embed-shield`; `tapmodel.ts` `decideTap("mediaEmbed")` |
| any | tap on note embed before its preview loads | preview not yet loaded, fallback button shown | RenderedSelected (touch first tap, editing) / note opens (touch second tap, desktop click, reading first tap) | the fallback button follows the same rule as the loaded preview, reading included | `elements/wiki-embed/view.tsx` `WikiEmbedMedia` fallback button; `tapmodel.ts` `decideEmbedTap` |
| any | first tap on TOC (title, empty state, or an entry) | touch pointer, not already selected at pointerdown | RenderedSelected | selects the TOC block like any rendered block; no jump yet. Trade-off: one extra tap to navigate on phones, in exchange for the TOC being selectable/movable/deletable instead of a jump-only trap. Desktop entry click jumps immediately | `elements/toc/extension.tsx` `TocView`; `tapmodel.ts` `decideTap("toc")` |
| RenderedSelected (TOC) | second tap on a TOC entry | touch pointer, was selected at pointerdown (or desktop click) | TextEdit (at that heading) | caret moves into the heading and it scrolls into view | `elements/toc/extension.tsx` `TocView` entry `onClick` |
| RenderedSelected | second tap on same rendered block (image / note embed / PDF-video-audio embed / block math / mermaid / attachment / link card) | touch pointer (block math: any pointer), was selected at pointerdown | edit UI for that block | image → caption input; math → math editor; mermaid → source editing, caret at end of code, keyboard allowed (`enterSource`); link card → URL editor; attachment → download; note embed → open; video/audio → native controls own taps on the element, caption tap toggles play/pause; PDF → taps inside the viewer are the viewer's, caption tap or the selected-state 打开/Open button opens it in a new tab; TOC entry → jump (row above) | `elements/image/extension.tsx` / `elements/wiki-embed/view.tsx` / `elements/link-card/extension.tsx` views, `elements/shared/mathView.tsx`; `elements/code-block/extension.tsx` `enterSource` |
| RenderedSelected | second tap on divider | touch pointer, was selected at pointerdown | RenderedSelected (unchanged) | explicit re-select (`decideTap` returns `reselect`): the divider has no editable attributes, so there is no edit UI and a tap never mutates the document (no surprise paragraph insert); operations live on the mobile context toolbar (duplicate/delete/more) and the long-press block menu | `tapmodel.ts` `decideTap("divider")`, plugin `click` → `selectRenderedNode` |
| RenderedSelected / BlockSelected | tap blank editor surface or outside document | target not interactive/overlay | Cleared | caret parked beside block, blur, no keyboard, no toolbar | `tapmodel.ts` `clearRenderedSelection`, plugin `mousedown` + document `click` |
| BlockSelected / RenderedSelected | any transaction | phone viewport | (unchanged) | `inputmode="none"` re-synced; cleared when selection becomes text — unless the tool panel owns it (below) | `tapmodel.ts` plugin `syncInputMode` |
| TextEdit | double-tap word | completes before 350ms hold | TextEdit (word selected) | native selection untouched; Aa sub-bar auto-shows | `longpress.ts` contract; `menus.tsx` `mobileBarMode` |
| any | drag from blank surface | touch pointer, or mouse in a phone viewport | (no marquee) | marquee is desktop-mouse only; touch keeps the long-press model below unchanged | `TiptapEditor.tsx` marquee effect (`pointerType` + `isMobileTapViewport` guards) |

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
| Lifted | Escape | — | idle | cancel without committing; clone/indicator removed; selection unchanged, editor stays blurred (not Cleared); click suppression armed at lift is cleared, so no residue eats the next legitimate click; the key is consumed (capture phase) and does not also trigger block-selection Escape | `longpress.ts` `escape`; `TiptapEditor.tsx` Escape handler (`suppressClickRef` cleared) |
| Lifted | pointercancel, second finger | — | idle | cancel without committing; clone/indicator removed; selection unchanged, editor stays blurred (not Cleared); trailing-click suppression expires via the pointer-up timeout | `longpress.ts` `cancel/down`; `TiptapEditor.tsx` `feedGesture` |
| pending | pointercancel, second finger | — | idle | gesture cancelled before lift; selection untouched | `longpress.ts` `cancel/down` |
| pending | Escape | — | idle | cancels the pending press: the 350ms timer is cleared and never lifts, the captured block is dropped, selection is untouched, and the key is consumed so it does not also become a block-selection Escape. Inputs and open menus/dialogs keep their own Escape | `TiptapEditor.tsx` Escape handler (capture); `longpress.ts` pending `escape` |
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
| TextEdit, collapsed caret | — | not in table | main bar | insert entry, heading/quote/list and indent transforms (indent buttons sink/lift a list item, else indent/outdent the paragraph like Tab/Shift-Tab), undo/redo, duplicate/delete, source, more entry, keyboard-toggle; **no turn entry on the main bar** | `menus.tsx` `MobileToolbar` main mode; `mobileBarMode` → `main` |
| TextEdit, markable selection | select text | selection can carry marks | Aa sub-bar | Aa chip shown; format actions keep selection; the turn (turn-into) panel entry lives only on this sub-bar | `menus.tsx` `MobileToolbar` aa mode (`openPanel("turn")`); `mobileBarMode` → `aa` |
| TextEdit | selection in code/math/cross-block, or rendered/block selection | non-empty, not markable | context bar | never inline format; chip 代码/Code (code), 公式/Math (math) or 选区/Sel (otherwise); undo/redo, duplicate, delete and the more entry only (code context additionally shows symbol keys) — no insert or turn entry | `menus.tsx` `MobileToolbar` context mode; `mobileBarMode` → `context`, `selectionContextKind` |
| TextEdit, collapsed caret in table cell | — | in table | table bar | table actions leading, then undo/redo and source; no insert/turn/more entry in the row — the more panel opens via the keyboard-toggle; markable selection in cell is Aa with table actions leading; a cell rectangle also keeps the table bar (never the context bar, whose duplicate/delete would act on the whole table) and adds TSV copy/cut/paste buttons | `menus.tsx` `MobileToolbar` table mode + keyboard-toggle; `mobileBarMode` → `table` |
| main / Aa / context / table bar | tap an available panel entry: insert (main only), turn (Aa only), more (main/context), or keyboard-toggle (any bar; the table bar's only route to the more panel) | panel not open (or different panel) | PanelOpen | panel height = last measured keyboard height, frozen at open (330px default before any measurement); `inputmode="none"` + ownership flag `data-mica-keyboard-panel`; focus and selection kept; bar row does not move across the swap (panel pins to no-keyboard bottom, revealed as keyboard slides away) | `menus.tsx` `MobileToolbar.openPanel/hideKeyboard`; `lib/keyboardBar.ts` `panelHeightFor`, `swapPanelTranslateY`, `DEFAULT_PANEL_HEIGHT` |
| PanelOpen | tap same panel entry again | — | bar (keyboard returns) | `inputmode` restored to pre-panel value, editor refocused, selection exactly as before | `menus.tsx` `openPanel` toggle → `closePanel(true)`, `restoreKeyboard` |
| PanelOpen | tap back into editor text | — | TextEdit (keyboard returns) | panel closes on editor pointerdown; same tap places caret and raises keyboard | `menus.tsx` `onEditorPointerDown` |
| PanelOpen | choose insert/turn action | — | bar (keyboard returns) | action applied, panel closed, inputmode restored | `menus.tsx` panel item handlers |
| PanelOpen | editor blur (tap outside) | — | Cleared-ish (bar unmounts) | panel must not outlive editing session; inputmode not left as `none` | `menus.tsx` `onBlur` → `closePanel(false)` |
| PanelOpen | any transaction | — | PanelOpen (unchanged) | tap-model sync must not clear panel-owned `inputmode="none"` | `tapmodel.ts` `syncInputMode` ownership check; `menus.tsx` `hideKeyboard` |
| keyboard open | visual viewport resize / selection change | caret under keyboard+bar | (unchanged) | scroll container nudged just enough to clear bar (incl. open panel height); never on scroll | `menus.tsx` `scrollCaretIntoView` |
| any | keyboard opens/closes | shrink below per-width baseline > 80px, or bottom inset > 160px | bar hugs keyboard top / screen bottom | measured height remembered for panel swap; omnibox alone does not count as keyboard | `lib/keyboardBar.ts` `isKeyboardOpen`, `keyboardHeight`, `useKeyboardBar` |

### Table cell selection and column widths

Drag-selecting across cells is stock behaviour, not Mica code: the
table extension's `tableEditing` plugin (prosemirror-tables) turns a
cross-cell drag into a `CellSelection` rectangle and marks its cells
`.selectedCell`; Mica only paints that class (paint-only overlay, no
layout shift) and adds the TSV clipboard layer stock lacks
(`tablesel.ts`). Delete/Backspace on a rectangle is likewise stock
(`deleteCellSelection`); Backspace with every cell selected deletes
the table (stock `deleteTableWhenAllCellsSelected`).

| Current | Action | Condition | Next | Side effects | Evidence |
|---|---|---|---|---|---|
| TextEdit in cell | drag across cell borders | mouse (touch drag scrolls instead; see below) | cell rectangle | `.selectedCell` highlight over the rectangle; Escape promotes to block-selecting the table, then clears (two-stage) | stock `tableEditing`; `tiptap.scss` `.selectedCell`; `selection.ts` `escapeBlockSelection` |
| cell rectangle | Mod/Ctrl+C or block-menu Copy | — | cell rectangle | clipboard `text/plain` is TSV (tab/newline/quote fields quoted spreadsheet-style, so Mica's own paste and Sheets/Excel read it back) | `tablesel.ts` `cellSelectionTsv`, `makeTableSelectionExtension`; `menus.tsx` `BlockMenuItems` |
| cell rectangle | Mod/Ctrl+X or block-menu Cut | copy succeeded | cell rectangle (blank) | cells emptied in one transaction; grid, header/align attrs and the rectangle itself survive | `tablesel.ts` `clearCellSelection` |
| caret in cell or cell rectangle | paste TSV | ≥2 columns, or any lines over a rectangle | cell rectangle over the written area | anchor = rectangle top-left or caret cell; a selection larger than the TSV **tiles** it (partial final repeat clipped at the selection edge; a single value fills the rectangle, one-column lines tile across columns); TSV larger than the selection writes full-size and **expands the table** with new rows/columns rather than clipping data; pasted cells are plain text, target header/align attrs survive; spanned tables (HTML paste only) refuse distribution and fall back to inline paste | `paste.ts` cell branch; `tablesel.ts` `pasteTsvIntoTable` |
| caret in cell | paste multi-line prose (no tabs) | no rectangle | TextEdit | unchanged: inline content with hard breaks, never distributed | `paste.ts` cell branch |
| cell rectangle | Mod/Ctrl+A | rectangle ≠ whole table | whole-table rectangle | next Mod/Ctrl+A falls through to the block-range cycle | `tablesel.ts` `selectAllTableCells`; `keymap.ts` Mod-a |
| TextEdit in cell | drag a column border | mouse, within ~5px of the border | TextEdit | stock `columnResizing` drag; **widths are session-only** — they live in the cell `colwidth` attr, which Markdown tables cannot express, so serialisation drops them and a reload returns to auto widths; no width syntax is invented in the file | `build.ts` `makeTable().configure({ resizable: true, cellMinWidth: 76 })`; `tiptap.scss` `.column-resize-handle` |
| mobile, caret in cell | horizontal swipe on a wide table | table wider than viewport | (unchanged) | the `.tableWrapper` scrolls horizontally; the table bar stays (add-row/add-column leading) | `tiptap.scss` `.tableWrapper`; `menus.tsx` `MobileToolbar` |

Touch has no rectangle drag-select: a touch drag on the table is
scroll/long-press territory, so on mobile a rectangle is reachable
only programmatically today; the table bar's copy/cut/paste buttons
exist for whenever one is active. This is a known gap, not a
regression.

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
    TextEdit --> Reading: header toggle
    BlockSelected --> Reading: header toggle
    Cleared --> Reading: header toggle
    Reading --> TextEdit: header toggle (caret restored, refocus)
    Reading --> Source: source toggle (reading cleared)
    Source --> TextEdit: source toggle (never back to Reading)
    TextEdit --> BlockSelected: marquee drag from blank surface
    Cleared --> BlockSelected: marquee drag from blank surface
    BlockSelected --> BlockSelected: marquee drag re-selects range
    BlockSelected --> Cleared: click blank surface
```

Mobile:

```mermaid
stateDiagram-v2
    state "Prior selection retained" as Retained
    [*] --> Cleared
    Cleared --> TextEdit: tap text (keyboard rises)
    Cleared --> RenderedSelected: first tap rendered block (inputmode=none)
    TextEdit --> RenderedSelected: first tap rendered block
    RenderedSelected --> EditUI: second tap (caption / math / mermaid source / URL / open / media play / TOC jump; divider re-selects)
    RenderedSelected --> Cleared: tap blank / outside
    TextEdit --> PanelOpen: tap panel entry (insert/more on main, turn on Aa, more via keyboard-toggle; panel = keyboard height)
    PanelOpen --> TextEdit: re-tap entry / tap text / choose action
    TextEdit --> Pending: touch down on block
    Pending --> TextEdit: release < 350ms (native tap)
    Pending --> Retained: move > 10px (scroll; selection kept, back to pre-press state)
    Pending --> Lifted: hold 350ms
    Pending --> Retained: Escape (timer cleared, never lifts, selection kept)
    Lifted --> MenuOpen: release unmoved
    Lifted --> BlockSelected: drag + release, drop commits (moved block selected, focused)
    Lifted --> Retained: Escape / cancel / 2nd finger, or own-boundary drop (selection unchanged, blurred only)
    TextEdit --> Reading: header toggle (keyboard + toolbar drop)
    Cleared --> Reading: header toggle
    Reading --> TextEdit: header toggle (caret restored, keyboard rises)
    Reading --> Reading: tap link / wikilink / tag (navigate), fold toggle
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

Wikilinks (`elements/wiki-link/extension.tsx` `wikiLinkClickOpens`) follow
the same editing-first policy and get no hover toolbar:

| Action | Behaviour |
|---|---|
| Editing plain click | Expands the atom to its `[[target|alias]]` source in an inline input for editing (Enter/blur commits, Esc cancels, empty target reverts); **never navigates**, so clicking a note link while writing cannot lose the editing position |
| Editing Mod-click (Cmd/Ctrl) / middle click | Opens the note (unresolved target prompts before creating) |
| Editing touch tap | First tap selects, second tap opens (no modifier on touch) |
| Reading plain click / tap | Opens the note directly |
| Shift/Alt click | Selection gesture only, either mode; never navigates |

Link cards keep their own click behaviour.

Inline `#tag` (`elements/tag/extension.ts` `tagClickOpens`,
`menus/link-hover.tsx` `TagHoverToolbar`): a tag is editable plain
text, so it follows the external-link policy above.

| Action | Behaviour |
|---|---|
| Editing plain click / touch tap | Places the caret only; **never opens**, so fixing a tag's spelling cannot navigate away. Text cursor, not pointer |
| Editing Mod-click (Cmd/Ctrl) / middle click | Opens the `#tag` search (tag mode, nested tag whole) |
| Editing hover (mouse) | Floating toolbar above the tag: `#tag` + open-search button |
| Editing selection touching a tag | Selection bubble (desktop) / Aa bar (mobile) carries an open-tag-search button for the whole nested tag — the touch route, since touch has no Mod-click |
| Shift/Alt click, drag-select onto a tag, double-click | Selection gestures only, in either mode: extend, drag-select, word-select; never navigate |
| Reading plain click / tap | Opens the `#tag` search directly (Reading table above); pointer cursor |

Completion menus (`[[`, `![[`, `#`, `/`) open on typing only
(`completion.ts` `completionShouldShow`): clicking or arrowing the
caret into existing trigger text does not pop the menu — Enter
there splits the paragraph instead of accepting a suggestion, and
the popover cannot swallow the click's mouseup. Editing the text
reopens it on the first keystroke; a caret move inside the open
menu's range keeps it open.

## Differences from AFFiNE and trade-offs

Only differences evidenced by code comments and the merged
implementation are listed; AFFiNE behaviour beyond those comments
was not re-verified for this document.

| Area | AFFiNE (per code comments) | Mica | Why / trade-off |
|---|---|---|---|
| Block selection model | AFFiNE's own block selection (`_onEsc`, note-keymap) | ProseMirror `NodeRangeSelection` from official `@tiptap/extension-node-range` | Composes with click/typing/undo/drag-handle semantics; no parallel selection state to keep in sync (`selection.ts` header) |
| Grip click | selects block (`_clickHandler`); re-click clears | same | Menu moved to floating toolbar More + right-click; one less menu pop per selection |
| Marquee drag | blank-surface drag selects blocks | same entry, blank starts only (gutters, gaps, tail); a drag starting on a block stays a text selection | One selection state: the marquee derives the same `NodeRangeSelection` as grip/Escape, so Delete/copy/grip-drag need no marquee-specific paths (`dragselect.ts`) |
| `+` handle | inserts empty paragraph directly, never a menu | same (Alt+click inserts above) | Block type choice stays in slash menu |
| Escape / Enter | two-stage Escape; Enter splits text vs non-text | same split, incl. image-only paragraph = non-text, table = non-text | Table has no AFFiNE note-Enter; Mica cell editing stays click/Tab (`selection.ts` `blockSelectionEnterKind`) |
| Rendered-block tap | select first, edit on second tap | same on touch; desktop only block math is two-stage | Desktop mouse keeps direct manipulation (`tapmodel.ts` `decideTap`) |
| Keyboard suppression | native layer can hide keyboard while keeping focus | pure-web fallback: `inputmode="none"` + blur/refocus when keyboard already up | No native shell; attribute flip alone does not reliably dismiss an open keyboard (`tapmodel.ts` `selectRenderedNode`) |
| Panel height | `staticHeight` default | measured keyboard height, 330px default before measurement, frozen at open | Toolbar row must not move across the swap (`lib/keyboardBar.ts`) |
| Mobile reorder | — (not evidenced) | long-press lift + clone overlay; grip hidden on phones | HTML5 drag never fires for touch; clone (not the block DOM) avoids ProseMirror DOM-observer reverts (`TiptapEditor.tsx` `liftBlock`) |
| Stationary long-press | — | opens block menu (preserves pre-existing Mica behaviour) | Grip hidden, so menu needs a touch entry |
| Paragraph Tab indent | indent level on the block model, multiple levels | one level of 2 leading spaces stored as paragraph text; further Tab swallowed | Markdown has no paragraph-indent form: 1-3 leading spaces re-parse as the same paragraph (file-preserved, visible via `white-space: break-spaces`), 4+ becomes an indented code block. External Markdown readers strip the spaces, so the level renders in Mica only (`keymap.ts` `handleTabFallback`) |
| Link click | opens on plain click (per gap audit B3) | plain click places caret; Mod/middle click or hover Open opens | Editing-first: a click on link text can never lose the editing position; cost is one modifier (`linkhover.ts`) |
| Inline #tag click | no inline tags (tags are properties) | editing plain click places caret, Mod/middle click or hover/selection open opens the `#tag` search; reading plain click opens it | Same editing-first rule as link text and wikilinks (`elements/tag/extension.ts` `tagClickOpens`, `elements/wiki-link/extension.tsx` `wikiLinkClickOpens`) |
| Turn into Divider | target offered for any block | empty blocks only | Never discards text to make a rule (`blockops.ts` `dividerNode`) |
| Batch turn into | applies to the selection | convertible blocks convert, others kept + counted in a toast | Mixed selections stay usable without silent loss (`turnIntoBlocks`) |
| Data model | AFFiNE block store | plain Markdown files remain the only source of truth | Project invariant; every state above is view/selection state only |
| Reading mode | header toggle, local `isReadOnlyMode`, resets per document, separate from permission `store.readonly` | same shape: header toggle, per-note session state, reset on switch; no permission channel exists in Mica | Reading is a viewing lock against mis-taps, not a stored preference — a persisted lock would surprise the next note (`lib/readingMode.ts`) |
| Table column widths | AFFiNE persists widths in its block store | session-only drag widths, dropped on save/reload | Markdown tables have no width syntax; inventing one would break the plain-file invariant (B26) |

## Verification status

- Table rectangle selection + session column widths (2026-12-28,
  `fix/p2-table-selection`): unit tests cover TSV serialisation,
  rectangle copy/cut, tiling paste, table expansion, Mod-a and
  colwidth non-serialisation; headless Chromium (mock API,
  production `dist`) desktop drag-rectangle highlight, Ctrl+C TSV,
  Ctrl+X clear, Ctrl+V restore, 1×2 TSV tiled into a 3×3 rectangle,
  column-border drag widening, saved Markdown without width syntax,
  width reset after reload; mobile table bar in a cell and touch
  swipe scrolling the wide-table wrapper. Screenshots and
  `results.json` under
  `~/workspace/your_files/mica-affine-test/p2-table-selection/`.
- Unit tests: 319 passing (`bun test tests` in
  `crates/mica-web`), typecheck clean, production build clean
  (2026-12-28 merge).
- Unit tests: 346 passing (`bun test tests` in
  `crates/mica-web`, incl. 14 new turn-into/link tests in
  `tests/tiptap-p2-turn-link.test.ts`), typecheck clean
  (2026-12-28, P2 turn/link branch). Production build was
  OOM-killed in the shared VM during this branch's verification;
  headless checks ran against the Vite dev server instead.
- Unit tests: 346 passing (`bun test tests` in
  `crates/mica-web`, incl. 14 marquee machine/geometry/backwards-range
  tests), typecheck clean, production build clean (2026-12-28).
- Headless Chromium (mock API, production `dist`): desktop
  Escape→block-select→ArrowDown→Escape; mobile fresh-load image
  two-stage tap, long-press lift/drag/drop reorder, panel swap at
  330px fallback with `inputmode` none/restored, page reload keeps
  editor mounted. Screenshots and `results.json` under
  `~/workspace/your_files/mica-affine-test/merged/`.
- Tab handling (`fix/p2-tab`): 344 unit tests passing
  (`tests/tiptap-tab.test.ts` covers paragraph indent round-trip,
  cap, swallow cases, code-block stock config), typecheck clean.
  Headless Chromium desktop (real `TiptapEditor` harness, CDP key
  events): paragraph Tab indents/caps/Shift-Tab removes and focus
  stays in the editor, heading Tab swallowed, code caret and
  multi-line selection indent ±2 spaces, list sink/lift and
  first-item swallow, table cell jump and first-cell Shift-Tab
  swallow.
- Reading mode (2026-12-28, `fix/p2-reading-toggle`): unit tests
  345 passing incl. 13 new (`tests/reading-mode.test.ts`),
  typecheck clean, production build clean. Headless Chromium
  (mock API, production `dist`) 25/25: desktop toggle,
  `contenteditable=false`, handle hidden, checkbox disabled and
  click-inert, typing inert, no block menu, wikilink / relative
  `.md` / external link navigation, reading→source→blocks,
  caret restore; mobile toggle visible, keyboard toolbar gone,
  body tap raises nothing, wikilink tap navigates. Screenshots
  under `~/workspace/your_files/mica-reading-test/`. One defect
  found by that check and fixed: React NodeViews did not re-read
  `ctx.readOnly` on toggle (checkbox stayed enabled, code caption
  button stayed) — they now re-render on the
  `READONLY_TOGGLE_META` transaction (`useReadOnlyTick`).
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
- Headless Chromium (mock API, production `dist`), marquee:
  28/28 desktop checks — left/right-gutter and end-blank drags
  select the covered blocks live with rectangle + toolbar, copy
  yields the blocks' Markdown, Escape and gutter click clear,
  Escape mid-drag restores the prior selection, text drag stays a
  text selection, gutter-only drag selects nothing, Delete/undo,
  grip-drag moves the marquee range, end-blank click places the
  caret, touch pointer and phone viewport never arm a marquee —
  plus edge auto-scroll on a 60-block note extending the range
  past the viewport. Screenshots and `results.json` under
  `~/workspace/your_files/mica-affine-test/drag-select/`.
- Two merge-time defects found by that check and fixed:
  panel-owned `inputmode="none"` was cleared by tap-model sync;
  `MobileToolbar` effect accessed `editor.view.dom` before mount
  and crashed the tree on reload.
- Paste-link + surround (2026-12-28, `fix/p2-paste-link`): 348 unit
  tests passing (16 new in `tests/tiptap-p2-paste-link.test.ts`),
  typecheck clean. Headless Chromium with the real `TiptapEditor`
  mounted (esbuild harness, CDP input): real-clipboard Ctrl+V of a
  URL over a selection produced `[文档](https://example.com/docs)`;
  `（` wrapped a selection; `[` once wrapped literally and twice
  converted to `[[笔记]]` with a rendered wiki link; backtick made
  inline code; `(` over code-block and inline-code selections
  replaced instead of wrapping.
- P2 embed/TOC/long-press-Escape fix (2026-12-28): unit tests
  334 passing, typecheck clean; headless Chromium (production
  harness build, mobile 390×844 touch + desktop 1280×900) 18/18 —
  TOC first-select/second-jump, video/audio first-select then
  caption play/pause, PDF first-select then Open button, divider
  first-select/second re-select with no document change, pending
  Escape never lifts, lifted Escape leaves no click suppression,
  desktop TOC jump / shield inert / Escape block-select unchanged.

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
