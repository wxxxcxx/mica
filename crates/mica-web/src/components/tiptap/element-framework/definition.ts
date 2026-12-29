// The one element definition (slim extension points,
// docs/design/extension-points.md). Every element describes
// itself once in elements/<name>/index.ts and registers with
// one line in element-framework/registry.ts — the only registry. Menus,
// toolbars, the mobile bar, the slash menu, the Turn-into list,
// the inline editor popover and the click matrix are all
// generated from these definitions; there is deliberately no
// unified Selection model, no all-purpose descriptor (schema
// origin, children, resolveContext …) and no runtime discovery.
//
// Data-driven rule: an action's `run` only dispatches a
// ProseMirror transaction (or a chain command, which is one),
// writes to the clipboard, or asks the host/dialog owner to open
// an editor whose confirmation dispatches a transaction. Actions
// never poke DOM state; components are pure renderers of the
// action data. Language/theme/toast are ambient state and
// deliberately not part of the context: components read them via
// hooks, non-React code via trCurrent/showToast at call time.
// Schema/parsing is not declared here either: it stays with the
// official Tiptap extensions assembled in ../build.ts
// (hand-written only where Tiptap ships no such node).
import type { ComponentType } from "react";
import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import {
  NodeSelection,
  TextSelection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import { Pencil, type LucideIcon } from "lucide-react";
import type { SlashGroupId } from "@/lib/slash";
import type { BlockRef, TurnIntoId } from "../blockops";
import type { EditorHost, EditorHostRef } from "../host";
import type { ClickPolicy } from "./click";

export type { ClickPolicy } from "./click";
export type LocalizedLabel = { zh: string; en: string };
export type ElementRange = { from: number; to: number };

/** Surfaces an action can be placed on. `context` is the
 *  right-click / long-press sheet, `more` the floating toolbar's
 *  More dropdown (flat), `overflow` the desktop selection
 *  toolbar's More (only what the icon row does not carry),
 *  `toolbar` the desktop icon row, `mobile` the mobile block bar,
 *  `slash` the slash menu, `inline` the selected inline
 *  element's action bar (element-framework/overlay.tsx). */
export type ElementSurface =
  | "context"
  | "more"
  | "overflow"
  | "toolbar"
  | "mobile"
  | "slash"
  | "inline";

/**
 * Dialog openers owned by the editor shell (TiptapEditor). The
 * dialogs themselves edit document data on confirm; actions only
 * request them. The same object travels inside the context.
 */
export type BlockDialogActions = {
  onSourceEdit: (block: BlockRef) => void;
  onConvertToPage: (block: BlockRef) => void;
  onMoveTo: (block: BlockRef) => void;
  onOrderedStart: (block: BlockRef) => void;
  onImageCaption: (
    pos: number,
    kind: "image" | "wikiEmbed",
    current: string,
    node: PMNode,
  ) => void;
  onReplaceImage: (pos: number, kind: "image" | "wikiEmbed", node: PMNode) => void;
};

/**
 * Lightweight context handed to actions, slash inserts and
 * editor popovers. Callers build it as a plain object (block
 * menus via blockContext() in ./actions, slash inserts, table
 * handles, the inline overlay and NodeViews inline); nothing is
 * resolved or enriched behind their back. Element-specific
 * coordinates (table row/col, list item) are derived by the
 * element's own actions from `block`/`atPos`/`axis`/`index`.
 */
export type ElementContext = {
  editor: Editor;
  host: EditorHost;
  /** Live host ref for long-lived async work (slash upload). */
  hostRef?: EditorHostRef;
  /** Primary block the surface was opened for. */
  block?: BlockRef;
  /** Effective block set: the block-range selection when the
   *  primary block is part of it, otherwise just the primary.
   *  Empty for inline/slash contexts. */
  blocks: BlockRef[];
  /** Inline range (slash insertion point / inline element). */
  range?: ElementRange;
  /** Doc pos the menu was opened at (right-click / long-press):
   *  table row/col and list item derive from here, not the caret. */
  atPos?: number;
  /** Table handles only: which axis, and the row/column index. */
  axis?: "row" | "column" | "both";
  index?: number;
  surface: ElementSurface;
  /** Absent when a NodeView builds the context (it has no shell
   *  dialogs); generic actions that need one no-op then. */
  dialogs?: BlockDialogActions;
  /** Mobile panel opener (turn-into swaps with the keyboard
   *  instead of opening a submenu). UI state owned by the mobile
   *  toolbar component; the action only requests it. */
  openPanel?: (kind: "turn") => void;
  /** Whether the mobile turn panel is currently open (active
   *  state of the turn-into button). */
  panelOpen?: boolean;
};

/** Context an editor popover body receives: the element's exact
 *  range is always known there. */
export type ElementEditorContext = ElementContext & { range: ElementRange };

export type ElementAction = {
  id: string;
  label: LocalizedLabel | ((ctx: ElementContext) => LocalizedLabel);
  icon?: LucideIcon;
  shortcut?: string;
  /** primary: top level of the context sheet / icon row;
   *  kind: the element's own submenu; more: the More group. */
  group: "primary" | "kind" | "more";
  danger?: boolean;
  /** Presence of a surface key places the action on that surface;
   *  the number is its order there. Placement is data so every
   *  surface renders the same action definitions in its own
   *  (historical) order without duplicating them. Kind-submenu
   *  and inline-bar actions render in returned order and leave
   *  this empty / `inline`-only. */
  order: Partial<Record<ElementSurface, number>>;
  /** Surfaces where a separator precedes this action. */
  separatorBefore?: ElementSurface[] | ((ctx: ElementContext) => ElementSurface[]);
  /** Per-surface icon override (mobile turn-into uses Replace,
   *  desktop/menus Repeat2 — same action, historical glyphs). */
  surfaceIcons?: Partial<Record<ElementSurface, LucideIcon>>;
  visible?: (ctx: ElementContext) => boolean;
  disabled?: (ctx: ElementContext) => boolean;
  active?: (ctx: ElementContext) => boolean;
  run?: (ctx: ElementContext) => void;
  submenu?: (ctx: ElementContext) => ElementAction[];
};

export function actionLabel(
  action: ElementAction,
  ctx: ElementContext,
): LocalizedLabel {
  return typeof action.label === "function" ? action.label(ctx) : action.label;
}

/** How an editor popover hands focus back when it closes:
 *  "after" = caret past the element (commit), "element" = back
 *  onto it (cancel), "none" = leave focus where the closing
 *  gesture put it (outside click, open). */
export type ElementEditorClose = (options?: {
  focus?: "after" | "element" | "none";
}) => void;

/** One Turn-into target. The conversion itself stays in
 *  turninto.ts (whole-block transaction); the element only
 *  declares that it can be turned into. */
export type TurnIntoSpec = {
  id: TurnIntoId;
  label: LocalizedLabel;
  icon: LucideIcon;
  /** Position in the Turn-into list (shared by every surface). */
  order: number;
};

/** One slash-menu entry contributed by an element. `catalogue`
 *  entries form the ranked slash catalogue (the old SLASH_ITEMS);
 *  non-catalogue entries are the fixed extras appended after the
 *  catalogue matches (TOC / toggle / link card / file / upload),
 *  matched by `matchWords` instead of the catalogue scorer. */
export type SlashSpec = {
  id: string;
  group: SlashGroupId;
  label: LocalizedLabel;
  desc: LocalizedLabel;
  md: string;
  kwZh: string;
  kwEn: string;
  catalogue: boolean;
  /** Catalogue position / extras position. */
  order: number;
  /** Extras only: query words that surface the entry. */
  matchWords?: string[];
  /** Insert at ctx.range. Implementations delete the slash range
   *  themselves (upload keeps it as an anchor until files land). */
  insert: (ctx: ElementContext) => void;
};

/**
 * The one element interface. `type` is the element's identity —
 * for most elements it is also the ProseMirror node/mark name,
 * which is the default block match. Elements whose blocks differ
 * (list = three list nodes, image = a block containing an image,
 * mermaid = codeBlock + language) narrow or widen it with
 * `match`. `label`/`icon` head the element's kind submenu.
 * Only declare the slots that exist: `actions` for menus and the
 * inline bar, `click` for the click matrix (executor in
 * ./click), `editor` + `at` for the inline popover, `slash` /
 * `turnInto` for insertion and conversion.
 */
export interface ElementDefinition {
  type: string;
  label: LocalizedLabel;
  icon: LucideIcon;
  match?: (ctx: ElementContext) => boolean;
  /** This element's own operations: kind-submenu entries for
   *  block elements, inline-bar entries for inline elements.
   *  Generic block operations are added by ./actions, not
   *  repeated here. Must return [] when the context does not
   *  actually cover this element (stale range, wrong block). */
  actions?: (ctx: ElementContext) => ElementAction[];
  click?: ClickPolicy;
  /** Popover body opened by the edit action / edit click
   *  (inline elements via element-framework/overlay.tsx; callout via its NodeView
   *  icon dropdown). Bodies derive everything from ctx.range /
   *  ctx.block and write only via transactions. */
  editor?: ComponentType<{ ctx: ElementEditorContext; close: ElementEditorClose }>;
  /** The element's exact range if one starts at `pos`, else null.
   *  Drives selection detection, stale-request refusal and the
   *  popover's focus return. */
  at?: (state: EditorState, pos: number) => ElementRange | null;
  slash?: SlashSpec[];
  turnInto?: TurnIntoSpec[];
}

/** The shared Edit action: opens the element's editor popover. */
export function editAction(
  type: string,
  valid: (ctx: ElementContext) => boolean,
): ElementAction {
  return {
    id: "edit",
    label: { zh: "编辑", en: "Edit" },
    icon: Pencil,
    group: "primary",
    order: { inline: 20 },
    visible: (ctx) => valid(ctx) && !ctx.host.session.readOnly,
    run: (ctx) => {
      if (ctx.range) requestElementEdit(ctx.editor, type, ctx.range);
    },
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
