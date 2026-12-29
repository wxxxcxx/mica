// Slim element extension interface.
//
// One ElementDefinition per element (elements/<name>/index.ts),
// listed once in ./registry. An element declares only what the
// surfaces actually consume: its type, the actions it contributes
// to menus/toolbars, its click policy, and its slash / Turn-into
// entries. There is deliberately no unified Selection model, no
// all-purpose descriptor (schema origin, children, resolveContext
// …), and no runtime discovery: the registry is a static list.
//
// Data-driven rule: an action's `run` only dispatches a
// ProseMirror transaction (or a chain command, which is one),
// writes to the clipboard, or asks the host/dialog owner to open
// an editor whose confirmation dispatches a transaction. Actions
// never poke DOM state; components are pure renderers of the
// action data. Language/theme/toast are ambient state and
// deliberately not part of the context: components read them via
// hooks, non-React code via trCurrent/showToast at call time.
import type { ComponentType } from "react";
import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import type { LucideIcon } from "lucide-react";
import type { SlashGroupId } from "@/lib/slash";
import type { BlockRef, TurnIntoId } from "../blockops";
import type { EditorHost, EditorHostRef } from "../host";

export type LocalizedLabel = { zh: string; en: string };

/** Surfaces an action can be placed on. `context` is the
 *  right-click / long-press sheet, `more` the floating toolbar's
 *  More dropdown (flat), `overflow` the desktop selection
 *  toolbar's More (only what the icon row does not carry),
 *  `toolbar` the desktop icon row, `mobile` the mobile block bar,
 *  `slash` the slash menu. */
export type ElementSurface =
  | "context"
  | "more"
  | "overflow"
  | "toolbar"
  | "mobile"
  | "slash";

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
 * Lightweight context handed to actions and slash inserts.
 * Callers build it as a plain object (block menus via
 * blockContext() in ./actions, slash inserts and NodeViews
 * inline); nothing is resolved or enriched behind their back.
 * Element-specific coordinates (table row/col, list item) are
 * derived by the element's own actions from `block`/`atPos`.
 */
export type ElementContext = {
  editor: Editor;
  host: EditorHost;
  /** Live host ref for long-lived async work (slash upload). */
  hostRef?: EditorHostRef;
  /** Primary block the surface was opened for. */
  block?: BlockRef;
  /** Effective block set: the block-range selection when the
   *  primary block is part of it, otherwise just the primary. */
  blocks: BlockRef[];
  /** Inline range (slash insertion point / inline element). */
  range?: { from: number; to: number };
  /** Doc pos the menu was opened at (right-click / long-press):
   *  table row/col and list item derive from here, not the caret. */
  atPos?: number;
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
   *  (historical) order without duplicating them. */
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

/** Click behaviour: edit-first elements take the caret on click,
 *  two-stage elements select first and edit/activate on the
 *  second click, activate elements act immediately, none means
 *  plain text behaviour. The per-type matrix is derived from the
 *  registry (clickPolicyFor in ./registry); the tap executor
 *  stays in ../tapmodel. */
export type ClickPolicy = "edit-first" | "two-stage" | "activate" | "none";

export type ClickSpec = {
  policy: ClickPolicy;
  /** Popover editor rendered by the element's NodeView, when it
   *  has one (callout type/emoji today). */
  editor?: ComponentType<{ ctx: ElementContext; close: () => void }>;
};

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
 * for most elements it is also the ProseMirror node name, which
 * is the default block match. Elements whose blocks differ
 * (list = three list nodes, image = a block containing an image,
 * mermaid = codeBlock + language) narrow or widen it with
 * `match`. `label`/`icon` head the element's kind submenu.
 * Schema/parsing is not declared here: it stays with the
 * official Tiptap extensions (hand-written only where Tiptap
 * ships no such node, e.g. callout).
 */
export interface ElementDefinition {
  type: string;
  label: LocalizedLabel;
  icon: LucideIcon;
  match?: (ctx: ElementContext) => boolean;
  /** This element's own operations (the kind submenu). Generic
   *  block operations are added by ./actions, not repeated here.
   *  Returned actions carry group "kind". */
  actions?: (ctx: ElementContext) => ElementAction[];
  click?: ClickSpec;
  slash?: SlashSpec[];
  turnInto?: TurnIntoSpec[];
}

export function actionLabel(
  action: ElementAction,
  ctx: ElementContext,
): LocalizedLabel {
  return typeof action.label === "function" ? action.label(ctx) : action.label;
}
