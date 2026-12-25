import { indentLevel, type BlockKind } from "./blocks";

/**
 * Pure block operations shared by the base block template (BlockShell) and
 * per-kind extensions. Everything here is a deterministic transform of the
 * Markdown source fragment — no private metadata ever lands in the file.
 * View-only state (folding) lives in localStorage, keyed by note path.
 */

/**
 * Selection-menu scope (design §5.1): inline formatting may be offered only
 * where a selection can carry inline Markdown markers. Code / Mermaid /
 * math / source-editing / non-text blocks are "none"; a per-kind extension
 * may narrow or widen this on its own sub-regions via
 * `data-selection-scope` (e.g. a table cell is "inline" inside a table).
 */
export type SelectionScope = "inline" | "none";

export function defaultSelectionScope(
  kind: BlockKind,
  sourceEditing: boolean,
): SelectionScope {
  if (sourceEditing) return "none";
  switch (kind) {
    case "paragraph":
    case "heading":
    case "list":
    case "todo":
    case "quote":
    case "callout":
      return "inline";
    default:
      // table (cells opt in per-cell in a later batch), code, mermaid,
      // math, divider: no inline-format menu.
      return "none";
  }
}

/** Strip inline Markdown markers (clear-format, §5.2). Lossless inverse of
 * the markers the selection menu itself can add. */
export function clearInlineFormat(text: string): string {
  let out = text;
  // Repeat so nested markers (**_x_**, ==**x**==) fully unwrap.
  for (let pass = 0; pass < 4; pass += 1) {
    const before = out;
    out = out
      .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, target, alias) => alias ?? target)
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/__([^_]+)__/g, "$1")
      .replace(/~~([^~]+)~~/g, "$1")
      .replace(/==([^=]+)==/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/\$([^$\n]+)\$/g, "$1")
      .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1$2")
      .replace(/(^|[^_])_([^_\n]+)_/g, "$1$2");
    if (out === before) break;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* List item subtree operations (§7). A list item owns the following   */
/* lines with a deeper indent level; add/delete/move act on the      */
/* whole subtree so nesting is never orphaned.                        */
/* ------------------------------------------------------------------ */

export type ListLineLike = { prefix: string; text: string };

export function listSubtreeEnd(lines: ListLineLike[], index: number): number {
  const level = indentLevel(lines[index]?.prefix ?? "");
  let end = index + 1;
  while (end < lines.length && indentLevel(lines[end].prefix) > level) end += 1;
  return end; // exclusive
}

export function listHasChildren(lines: ListLineLike[], index: number): boolean {
  return listSubtreeEnd(lines, index) > index + 1;
}

/** Insert a new sibling after the item's whole subtree. */
export function addListItemAfter<T extends ListLineLike>(
  lines: T[],
  index: number,
  makeLine: (after: T) => T,
): { lines: T[]; insertedAt: number } {
  const at = listSubtreeEnd(lines, index);
  const next = [...lines];
  next.splice(at, 0, makeLine(lines[index]));
  return { lines: next, insertedAt: at };
}

/** Delete the item together with its subtree. */
export function deleteListItem<T extends ListLineLike>(lines: T[], index: number): T[] {
  const end = listSubtreeEnd(lines, index);
  return [...lines.slice(0, index), ...lines.slice(end)];
}

/**
 * Move the item's subtree past the previous/next sibling subtree.
 * Returns null when there is no sibling in that direction.
 */
export function moveListItem<T extends ListLineLike>(
  lines: T[],
  index: number,
  direction: -1 | 1,
): { lines: T[]; movedTo: number } | null {
  const level = indentLevel(lines[index].prefix);
  const end = listSubtreeEnd(lines, index);
  if (direction === 1) {
    if (end >= lines.length || indentLevel(lines[end].prefix) !== level) return null;
    const siblingEnd = listSubtreeEnd(lines, end);
    const next = [
      ...lines.slice(0, index),
      ...lines.slice(end, siblingEnd),
      ...lines.slice(index, end),
      ...lines.slice(siblingEnd),
    ];
    return { lines: next, movedTo: index + (siblingEnd - end) };
  }
  if (index === 0) return null;
  // Walk back to the previous sibling at the same level.
  let prev = index - 1;
  while (prev >= 0 && indentLevel(lines[prev].prefix) > level) prev -= 1;
  if (prev < 0 || indentLevel(lines[prev].prefix) !== level) return null;
  const next = [
    ...lines.slice(0, prev),
    ...lines.slice(index, end),
    ...lines.slice(prev, index),
    ...lines.slice(end),
  ];
  return { lines: next, movedTo: prev };
}

/**
 * Renumber ordered items in place (§7: real numbers on disk, auto-reorder
 * after edits). The first ordered item of a run keeps its number as the
 * start number; a run breaks at a shallower line or a non-ordered item at
 * the same level.
 */
export function renumberOrdered<T extends ListLineLike>(lines: T[]): T[] {
  const counters = new Map<number, number>();
  return lines.map((line) => {
    const level = indentLevel(line.prefix);
    for (const key of [...counters.keys()]) {
      if (key > level) counters.delete(key);
    }
    const ordered = line.prefix.match(/^(\s*)(\d+)(\.\s+)$/);
    if (!ordered) {
      counters.delete(level);
      return line;
    }
    const current = counters.get(level);
    const number = current === undefined ? Number(ordered[2]) : current + 1;
    counters.set(level, number);
    const prefix = `${ordered[1]}${number}${ordered[3]}`;
    return prefix === line.prefix ? line : { ...line, prefix };
  });
}

/* ------------------------------------------------------------------ */
/* Fold view state (§6/§7): localStorage only, never in the file.     */
/* Keys are content-derived (level + text + occurrence among equals)  */
/* so they survive unrelated edits elsewhere in the note.             */
/* ------------------------------------------------------------------ */

const FOLD_STORAGE_PREFIX = "mica:fold:";

export function foldKey(level: number, text: string, occurrence: number): string {
  return `${level}:${occurrence}:${text.trim()}`;
}

/** Occurrence index of each line among identical (level, text) lines. */
export function foldOccurrences(items: { level: number; text: string }[]): number[] {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const id = `${item.level}:${item.text.trim()}`;
    const occurrence = seen.get(id) ?? 0;
    seen.set(id, occurrence + 1);
    return occurrence;
  });
}

export function loadFolded(notePath: string): Set<string> {
  try {
    const raw = window.localStorage.getItem(FOLD_STORAGE_PREFIX + notePath);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? new Set(parsed.filter((v): v is string => typeof v === "string"))
      : new Set();
  } catch {
    return new Set();
  }
}

export function saveFolded(notePath: string, folded: Set<string>): void {
  try {
    window.localStorage.setItem(
      FOLD_STORAGE_PREFIX + notePath,
      JSON.stringify([...folded]),
    );
  } catch {
    // View state only; storage failure must never break editing.
  }
}
