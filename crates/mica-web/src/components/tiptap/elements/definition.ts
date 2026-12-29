// The one element definition shape (docs/design/extension-points.md).
// Deliberately small: an element declares which PM node type(s) it
// covers and the actions its menus offer, plus — only where they
// exist — a click policy, a slash entry, and a turn-into entry.
// Everything else (schema, parsing, NodeView, click handling) stays
// in the element's own extension code; this type does not try to
// describe it.
import type { Editor } from "@tiptap/core";
import type { LucideIcon } from "lucide-react";
import type { BlockRef } from "../blockops";

export type Label = { zh: string; en: string };

/** One menu entry. `run` dispatches document transaction(s) only. */
export type ElementAction = {
  id: string;
  label: Label;
  icon: LucideIcon;
  shortcut?: string;
  danger?: boolean;
  separatorBefore?: boolean;
  disabled?: boolean;
  run: () => void;
  submenu?: ElementAction[];
};

/** What an element needs to build its actions for one block. */
export type ElementActionContext = {
  editor: Editor;
  /** Top-level block the menu/handle was opened on. */
  block: BlockRef;
  /** Doc pos the menu was opened at (right-click / long-press). */
  atPos?: number;
  /** Table handles only: which axis, and the row/column index. */
  axis?: "row" | "column" | "both";
  index?: number;
  /** Host dialog for the ordered-list start number, when available. */
  onOrderedStart?: (block: BlockRef) => void;
};

/**
 * Declared click behaviour, for documentation and inventory only —
 * there is no generic click executor; each element's existing
 * handlers implement it. "none": plain text editing (click places
 * the caret). "edit-first": click edits source, Mod+click opens.
 * "two-stage": first click selects, second click/Enter edits.
 * "activate": click opens/activates directly.
 */
export type ClickPolicy = "none" | "edit-first" | "two-stage" | "activate";

export type ElementDefinition = {
  /** PM node type name(s) this definition's actions apply to. */
  type: string | readonly string[];
  /** Submenu trigger label/icon in the block menu. */
  label: Label;
  icon: LucideIcon;
  actions: (ctx: ElementActionContext) => ElementAction[];
  click?: ClickPolicy;
  slash?: {
    id: string;
    group: "basic" | "list" | "insert" | "extended";
    label: Label;
    description: Label;
    keywords: Label;
  };
  turnInto?: {
    id: string;
    label: Label;
    icon: LucideIcon;
    insert: (ctx: ElementActionContext) => boolean;
  };
};

/** Node type names covered by a definition, as a list. */
export function elementTypes(definition: ElementDefinition): readonly string[] {
  return typeof definition.type === "string" ? [definition.type] : definition.type;
}
