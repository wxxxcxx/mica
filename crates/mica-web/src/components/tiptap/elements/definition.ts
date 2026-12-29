// The one element definition (slim extension points): every
// element describes itself once in elements/<name>/index.ts and
// registers with one line in elements/index.ts. Toolbars, the
// editor popover and click handling read this shape; slash and
// turn-into are optional slots for block elements to fill in
// later — inline elements leave them empty. Schema assembly
// stays in build.ts: a definition never duplicates it.
import type { ComponentType } from "react";
import type { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Pencil, type LucideIcon } from "lucide-react";
import type { BlockRef } from "../blockops";
import type { EditorHost } from "../host";
import type { ClickPolicy } from "./click";

export type ElementRange = { from: number; to: number };

export type ElementContext = {
  editor: Editor;
  host: EditorHost;
  /** The element's document range (slash text range for slash). */
  range: ElementRange;
  /** Block elements only: the block being acted on. */
  block?: BlockRef;
};

export type ElementAction = {
  id: string;
  label: { zh: string; en: string };
  icon: LucideIcon;
  visible?: (ctx: ElementContext) => boolean;
  run: (ctx: ElementContext) => void;
};

/** How an editor popover hands focus back when it closes:
 *  "after" = caret past the element (commit), "element" = back
 *  onto it (cancel), "none" = leave focus where the closing
 *  gesture put it (outside click, open). */
export type ElementEditorClose = (options?: {
  focus?: "after" | "element" | "none";
}) => void;

export type ElementDefinition = {
  type: string; // "wikiLink" | "tag" | "link" | …
  label: { zh: string; en: string };
  actions: (ctx: ElementContext) => ElementAction[];
  click?: ClickPolicy;
  /** Popover body opened by the edit action / edit click. */
  editor?: ComponentType<{ ctx: ElementContext; close: ElementEditorClose }>;
  /** The element's exact range if one starts at `pos`, else null.
   *  Drives selection detection, stale-request refusal and the
   *  popover's focus return. */
  at?: (state: EditorState, pos: number) => ElementRange | null;
  slash?: {
    label: { zh: string; en: string };
    icon: LucideIcon;
    insert: (ctx: ElementContext) => void;
  };
  turnInto?: {
    label: { zh: string; en: string };
    icon: LucideIcon;
    run: (ctx: ElementContext) => boolean;
  };
};

/** The shared Edit action: opens the element's editor popover. */
export function editAction(
  type: string,
  valid: (ctx: ElementContext) => boolean,
): ElementAction {
  return {
    id: "edit",
    label: { zh: "编辑", en: "Edit" },
    icon: Pencil,
    visible: (ctx) => valid(ctx) && !ctx.host.session.readOnly,
    run: (ctx) => requestElementEdit(ctx.editor, type, ctx.range),
  };
}

// ---------------------------------------------------------- requests
// Click handlers and actions ask the overlay to open an element's
// editor by type + range only — never a DOM node or a draft; the
// overlay re-derives everything from the document, so a stale
// request renders nothing. A DOM CustomEvent on the editor root
// scopes the request to this editor instance without threading
// callbacks through extensions.

export type ElementEditRequest = { type: string; range: ElementRange };

export const ELEMENT_EDIT_EVENT = "mica:element-edit";

export function requestElementEdit(
  editor: { view: { dom: HTMLElement }; isDestroyed?: boolean },
  type: string,
  range: ElementRange,
): void {
  if (editor.isDestroyed) return;
  editor.view.dom.dispatchEvent(
    new CustomEvent<ElementEditRequest>(ELEMENT_EDIT_EVENT, {
      detail: { type, range },
      bubbles: true,
    }),
  );
}

// ---------------------------------------------------------- selection
// A click only changes the selection; what surfaces next — action
// toolbar or editor popover — is a function of that selection
// plus the origin recorded on the selection transaction: "edit"
// (desktop plain click, touch second tap) opens the popover,
// "select" (touch first tap, keyboard selection with no meta)
// shows the toolbar.

export const ELEMENT_SELECTION_ORIGIN = "micaElementSelectionOrigin";
export type ElementSelectionOrigin = "edit" | "select";

/** Dispatch a selection-only transaction for an element range:
 *  NodeSelection for an inline atom, exact text range otherwise. */
export function selectElement(
  editor: {
    state: EditorState;
    view: { dispatch: (transaction: Transaction) => void; focus: () => void };
    isDestroyed?: boolean;
  },
  range: ElementRange,
  origin: ElementSelectionOrigin,
): void {
  if (editor.isDestroyed) return;
  const { doc } = editor.state;
  const node = doc.nodeAt(range.from);
  const selection =
    node?.isInline && range.from + node.nodeSize === range.to
      ? NodeSelection.create(doc, range.from)
      : TextSelection.create(doc, range.from, range.to);
  editor.view.dispatch(
    editor.state.tr.setSelection(selection).setMeta(ELEMENT_SELECTION_ORIGIN, origin),
  );
  editor.view.focus();
}
