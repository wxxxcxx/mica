// Mobile tap model (AFFiNE mobile research §3/§7): blocks you can
// type into (text/heading/list/quote/callout/code/table cell) edit
// on a single tap; rendered blocks (image, block math, Mermaid
// preview, divider, attachment, link card, PDF/video/audio embed,
// TOC) select on the first tap and open their editor / action on
// the second tap or via their edit button. The divider has no
// editable attributes, so its second tap is an explicit re-select
// (operations live on the mobile toolbar / long-press menu), never
// a document mutation.
//
// Selection is a plain ProseMirror NodeSelection on the rendered
// node (the same selection ProseMirror itself creates for atoms),
// so it composes with the block-range selection in ./selection
// (NodeRangeSelection) instead of inventing a parallel state: a
// later block-selection layer can map either one to "this block is
// selected". Desktop keeps its behaviour except block math, which
// becomes two-stage everywhere (AFFiNE desktop does the same).
import { useRef } from "react";
import { Extension, type Editor } from "@tiptap/core";
import { NodeSelection, Plugin, PluginKey, TextSelection, type Selection } from "@tiptap/pm/state";
import { isNodeRangeSelection } from "@tiptap/extension-node-range";
import { decideElementClick } from "./element-framework/click";

/** Must match MOBILE_TOOLBAR_QUERY in ./menus (phones, either
 *  orientation). Duplicated to avoid an import cycle:
 *  menus -> extensions -> tapmodel. */
export const MOBILE_TAP_QUERY =
  "(max-width: 767px), (max-height: 500px) and (pointer: coarse)";

/** Node types whose NodeSelection means "rendered block selected":
 *  selecting one must not summon the on-screen keyboard. codeBlock
 *  only reaches NodeSelection as a Mermaid preview (the guard in
 *  ./elements/mermaid/schema.ts) or via keyboard block selection, never while typing. */
export const RENDERED_NODE_TYPES = new Set([
  "image",
  "wikiEmbed",
  "blockMath",
  "horizontalRule",
  "linkCard",
  "tocBlock",
  "codeBlock",
]);

/** DOM subtrees that count as rendered-block surface for tap
 *  purposes (the divider has no NodeView, hence the bare `hr`). */
const RENDERED_DOM_SELECTOR = [
  ".mica-embed-image",
  ".mica-embed-media",
  ".mica-embed-note",
  ".mica-file-card-wrap",
  ".mica-block-math",
  ".mica-link-card-wrap",
  ".mica-toc",
  ".mermaid-block",
  "hr",
].join(", ");

export type TapKind =
  | "image"
  | "math"
  | "mermaid"
  | "linkCard"
  | "attachment"
  | "noteEmbed"
  | "mediaEmbed"
  | "toc"
  | "divider";
/** "reselect" is the divider's second tap: stay selected, no edit
 *  UI exists and none is faked. */
export type TapDecision = "select" | "edit" | "reselect" | "default";

/**
 * The two-stage rule in one place. `wasSelected` is the selection
 * state at pointerdown, before ProseMirror's own click handling
 * selects the atom (by click time it always looks selected).
 * Desktop (`touch: false`) keeps the old behaviour except block
 * math, which is two-stage on every pointer (AFFiNE desktop too):
 * a desktop TOC click jumps, media controls work immediately.
 */
export function decideTap(kind: TapKind, wasSelected: boolean, touch: boolean): TapDecision {
  if (!touch && kind !== "math") return "default";
  // The shared two-stage policy (elements/click): first tap
  // selects, second edits. Block math is two-stage on desktop
  // too, hence touch:true forces the policy there.
  const decision = decideElementClick(
    "two-stage",
    { button: 0, detail: 1 },
    { readOnly: false, touch: true, wasSelected },
  );
  if (kind === "divider") return decision === "edit" ? "reselect" : "select";
  return decision === "edit" ? "edit" : "select";
}

export type EmbedTapKind = "image" | "mediaEmbed" | "noteEmbed" | "attachment";
/** "activate" is the first-tap action: open the note, download the
 *  attachment, run the media action, or fullscreen the image. */
export type EmbedTapDecision = "activate" | "select" | "edit" | "default";

/**
 * Embed click decision across reading/editing. Reading mode has no
 * select-first stage (spec: wikilink / note embed / attachment act
 * on the first tap), so every embed kind activates immediately —
 * media and image embeds used to select (or do nothing) on the
 * first reading tap, leaving mobile readers with no way to play a
 * video or fullscreen an image. Editing keeps the two-stage touch
 * model and desktop defaults from decideTap.
 */
export function decideEmbedTap(
  kind: EmbedTapKind,
  readOnly: boolean,
  touch: boolean,
  wasSelected: boolean,
): EmbedTapDecision {
  // Reading activates on the first tap under every policy
  // (elements/click); editing keeps the two-stage model below.
  if (readOnly) return "activate";
  const decision = decideTap(kind, wasSelected, touch);
  return decision === "reselect" ? "select" : decision;
}

export function isMobileTapViewport(): boolean {
  return typeof window !== "undefined" && Boolean(window.matchMedia?.(MOBILE_TAP_QUERY).matches);
}

/** Touch tap, as opposed to a mouse click in a narrow window.
 *  Pointer Events carry pointerType on pointerdown; where a click
 *  event lacks it, fall back to the coarse-pointer media query. */
export function isTouchPointer(event: { pointerType?: string }): boolean {
  if (event.pointerType) return event.pointerType === "touch";
  return (
    typeof window !== "undefined" &&
    Boolean(window.matchMedia?.("(pointer: coarse)").matches)
  );
}

/** True when the selection is a rendered block (or a block range),
 *  i.e. focus should be kept for block tools but no keyboard shown. */
export function selectionSuppressesKeyboard(selection: Selection): boolean {
  if (isNodeRangeSelection(selection)) return true;
  return selection instanceof NodeSelection && RENDERED_NODE_TYPES.has(selection.node.type.name);
}

export function nodePos(getPos: unknown): number | null {
  if (typeof getPos !== "function") return null;
  const pos = (getPos as () => number | undefined)();
  return typeof pos === "number" ? pos : null;
}

export function isNodeSelected(editor: Editor, pos: number | null): boolean {
  if (pos === null) return false;
  const { selection } = editor.state;
  return selection instanceof NodeSelection && selection.from === pos;
}

/**
 * Select a rendered node without summoning the keyboard: on phones
 * the editor root gets inputmode="none" before focus (the AFFiNE
 * pure-web fallback), so focus and the mobile toolbar stay while
 * the keyboard stays down. If the keyboard is already up (focus
 * held with a normal inputmode), blur+refocus is what dismisses it;
 * merely flipping the attribute does not reliably do so.
 */
export function selectRenderedNode(editor: Editor, pos: number | null): boolean {
  if (pos === null || editor.isDestroyed) return false;
  if (pos < 0 || pos >= editor.state.doc.content.size) return false;
  const node = editor.state.doc.nodeAt(pos);
  if (!node || !RENDERED_NODE_TYPES.has(node.type.name) || !NodeSelection.isSelectable(node)) {
    return false;
  }
  editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)));
  if (isMobileTapViewport()) {
    const dom = editor.view.dom as HTMLElement;
    const hadKeyboardMode = dom.getAttribute("inputmode") !== "none";
    dom.setAttribute("inputmode", "none");
    if (editor.isFocused && hadKeyboardMode) dom.blur();
    dom.focus({ preventScroll: true });
  } else if (!editor.isFocused) {
    editor.view.dom.focus({ preventScroll: true });
  }
  return true;
}

/**
 * Per-NodeView tap tracking. Records pointer type and selection
 * state at pointerdown (by click time ProseMirror has already
 * selected the atom, so "second tap" is unobservable there), and
 * keeps a touch tap from focusing the editor on mousedown — focus
 * is restored by selectRenderedNode with inputmode="none" set, so
 * the keyboard never starts opening.
 */
export function useTapTracker(editor: Editor, getPos: unknown) {
  const tapRef = useRef({ touch: false, wasSelected: false });
  return {
    onPointerDown(event: React.PointerEvent) {
      tapRef.current = {
        touch: isTouchPointer(event),
        wasSelected: isNodeSelected(editor, nodePos(getPos)),
      };
    },
    onMouseDown(event: React.MouseEvent) {
      if (tapRef.current.touch) event.preventDefault();
    },
    decision(kind: TapKind): TapDecision {
      return decideTap(kind, tapRef.current.wasSelected, tapRef.current.touch);
    },
    select(): boolean {
      return selectRenderedNode(editor, nodePos(getPos));
    },
    get touch(): boolean {
      return tapRef.current.touch;
    },
    get wasSelected(): boolean {
      return tapRef.current.wasSelected;
    },
  };
}

/**
 * Clear a rendered-block (or block-range) selection, AFFiNE-style:
 * ProseMirror always holds a selection, so "cleared" is a collapsed
 * text selection next to the block, blurred so no caret, keyboard
 * or mobile toolbar shows. The next text tap re-enters editing.
 */
export function clearRenderedSelection(editor: Editor): boolean {
  if (editor.isDestroyed || !selectionSuppressesKeyboard(editor.state.selection)) return false;
  const { selection, doc } = editor.state;
  const near = TextSelection.near(doc.resolve(Math.min(selection.from, doc.content.size)));
  editor.view.dispatch(editor.state.tr.setSelection(near));
  (editor.view.dom as HTMLElement).blur();
  return true;
}

/** Drop the keyboard suppression synchronously, before the browser
 *  decides whether this tap summons the keyboard. */
export function allowKeyboard(editor: Editor): void {
  const dom = editor.view.dom as HTMLElement;
  delete dom.dataset.micaKeyboardPanel;
  dom.removeAttribute("inputmode");
}

/**
 * Plugin half of the tap model:
 * - keeps inputmode="none" in sync with rendered/block selection
 *   (covers keyboard-driven selection too: Escape, arrows, grip);
 * - a tap on editable text clears inputmode at pointerdown, so
 *   leaving a selected rendered block for a text block still pops
 *   the keyboard on that same tap;
 * - a tap on blank editor surface while a rendered block (or block
 *   range) is selected clears the selection instead of dropping a
 *   caret at the document end;
 * - the divider has no NodeView, so its tap model is handled
 *   here: first tap selects (without keyboard), second tap is an
 *   explicit re-select — there is no divider edit UI, and a tap
 *   must never mutate the document (no surprise paragraph insert).
 */
export function makeTapModel() {
  return Extension.create({
    name: "micaTapModel",
    addProseMirrorPlugins() {
      const editor = this.editor as Editor;
      let lastPointerTouch = false;
      // Divider selection state at pointerdown, before ProseMirror
      // selects the atom: distinguishes first tap from second.
      let dividerWasSelected = false;
      const syncInputMode = () => {
        if (editor.isDestroyed) return;
        const dom = editor.view.dom as HTMLElement;
        // The mobile tool panel (menus.tsx) owns inputmode="none"
        // while it swaps with the keyboard, whatever the selection
        // is; this sync must not clear it on the next transaction.
        if (dom.dataset.micaKeyboardPanel === "1") {
          dom.setAttribute("inputmode", "none");
          return;
        }
        if (isMobileTapViewport() && selectionSuppressesKeyboard(editor.state.selection)) {
          dom.setAttribute("inputmode", "none");
        } else if (dom.getAttribute("inputmode") === "none") {
          dom.removeAttribute("inputmode");
        }
      };
      const clearSelectionOnBlank = (event: MouseEvent): boolean => {
        if (event.target !== editor.view.dom) return false;
        return clearRenderedSelection(editor);
      };
      return [
        new Plugin({
          key: new PluginKey("micaTapModel"),
          view: () => {
            // Blank surface around the document (below the last
            // block, margins) lives outside the editor DOM, so the
            // clear-selection tap is heard at document level.
            // Interactive elements and overlay surfaces (toolbars,
            // menus, popovers, dialogs) keep their own actions.
            const onDocumentClick = (event: MouseEvent) => {
              const target = event.target as HTMLElement;
              if (editor.view.dom.contains(target)) return;
              if (
                target.closest(
                  "button, a, input, textarea, select, [contenteditable], [role='menu'], [role='dialog'], [role='listbox'], [data-radix-popper-content-wrapper], .mica-mobile-toolbar, .mica-sel-toolbar",
                )
              ) {
                return;
              }
              clearRenderedSelection(editor);
            };
            document.addEventListener("click", onDocumentClick);
            return {
              update: syncInputMode,
              destroy: () => {
                document.removeEventListener("click", onDocumentClick);
                (editor.view.dom as HTMLElement).removeAttribute("inputmode");
              },
            };
          },
          props: {
            handleDOMEvents: {
              pointerdown: (_view, event) => {
                lastPointerTouch = isTouchPointer(event as PointerEvent);
                const target = event.target as HTMLElement;
                const hr = target.closest("hr");
                dividerWasSelected = Boolean(
                  hr && isNodeSelected(editor, editor.view.posAtDOM(hr, 0)),
                );
                if (!target.closest(RENDERED_DOM_SELECTOR)) allowKeyboard(editor);
                return false;
              },
              mousedown: (_view, event) => {
                const target = event.target as HTMLElement;
                if (!target.closest(RENDERED_DOM_SELECTOR)) allowKeyboard(editor);
                if (clearSelectionOnBlank(event)) {
                  event.preventDefault();
                  return true;
                }
                // Divider first tap: keep focus/keyboard out of it;
                // the click below makes the selection.
                if (lastPointerTouch && target.closest("hr")) event.preventDefault();
                return false;
              },
              click: (_view, event) => {
                const target = event.target as HTMLElement;
                const hr = target.closest("hr");
                if (hr && lastPointerTouch) {
                  // "select" (first tap) and "reselect" (second)
                  // both land here; re-selecting is the whole
                  // second-tap behaviour by design (see header).
                  const decision = decideTap("divider", dividerWasSelected, true);
                  if (decision === "select" || decision === "reselect") {
                    return selectRenderedNode(editor, editor.view.posAtDOM(hr, 0));
                  }
                }
                return false;
              },
          },
          },
        }),
      ];
    },
  });
}
