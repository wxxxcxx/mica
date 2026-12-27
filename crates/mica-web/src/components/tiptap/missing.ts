// Pure helpers + view-state plugins for the replication-doc items that
// batch 3 left unimplemented. Nothing here writes private syntax into the
// file: fold state is localStorage view state, TOC/link-card/file-card
// render from ordinary Markdown, multi-block selection is editor state.
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Node as PMNode } from "@tiptap/pm/model";

// ------------------------------------------------------------ fold state
// Toggle headings and nested list items fold as pure view state
// (replication doc §6-7, approved lossy scheme): the Markdown file is
// untouched, the folded set lives in localStorage per note, and a
// heading folds every following top-level block up to the next heading
// of the same or higher level (its "children").
export type Foldable = {
  key: string;
  kind: "list" | "heading";
  pos: number;
  node: PMNode;
  level: number;
  /** Ranges hidden while this item is folded. */
  ranges: { from: number; to: number }[];
};

function foldStorageKey(notePath: string): string {
  return `mica:fold:${notePath}`;
}

export function loadFolded(notePath: string): Set<string> {
  try {
    const raw = localStorage.getItem(foldStorageKey(notePath));
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((v) => typeof v === "string") : []);
  } catch {
    return new Set();
  }
}

export function saveFolded(notePath: string, folded: Set<string>): void {
  try {
    localStorage.setItem(foldStorageKey(notePath), JSON.stringify([...folded]));
  } catch {
    // View state only; storage failure must not break editing.
  }
}

/** FNV-1a hash, hex. Stable across sessions (no seed). */
function hashText(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/**
 * Structural signature of a node subtree (types + text + key attrs),
 * used for fold keys. The foldable's own title/first line is excluded
 * by the caller, so renaming a heading or list item keeps its fold
 * state; inserting blocks elsewhere also keeps it (no positional
 * component). Editing the folded children changes the signature and
 * the fold simply lapses to expanded — never to a wrong block.
 */
function signature(node: PMNode): string {
  const parts: string[] = [node.type.name];
  if (node.isText) parts.push(node.text ?? "");
  const level = node.attrs?.level;
  if (typeof level === "number") parts.push(`L${level}`);
  node.forEach((child) => parts.push(signature(child)));
  return parts.join("\u0001");
}

const LIST_TYPES = ["bulletList", "orderedList", "taskList"];

/** Toggle headings (with a section below them) + list items with a nested list. */
export function foldablesIn(doc: PMNode): Foldable[] {
  const out: Foldable[] = [];
  const seen = new Map<string, number>();
  const keyFor = (base: string) => {
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return `${base}#${n}`;
  };

  // Headings: children are the following top-level blocks until a
  // heading of the same or higher level.
  const blocks: { pos: number; node: PMNode }[] = [];
  doc.forEach((node, offset) => blocks.push({ pos: offset, node }));
  blocks.forEach((block, index) => {
    if (block.node.type.name !== "heading") return;
    const level = Number(block.node.attrs.level ?? 1);
    const children: { pos: number; node: PMNode }[] = [];
    for (let i = index + 1; i < blocks.length; i += 1) {
      const next = blocks[i];
      if (
        next.node.type.name === "heading" &&
        Number(next.node.attrs.level ?? 1) <= level
      ) {
        break;
      }
      children.push(next);
    }
    if (!children.length) return;
    const sig = children.map((child) => signature(child.node)).join("\u0002");
    out.push({
      key: keyFor(`h${level}:${hashText(sig)}`),
      kind: "heading",
      pos: block.pos,
      node: block.node,
      level,
      ranges: children.map((child) => ({
        from: child.pos,
        to: child.pos + child.node.nodeSize,
      })),
    });
  });

  // List items: children are the nested lists (first paragraph excluded).
  doc.descendants((node, pos) => {
    if (node.type.name !== "listItem" && node.type.name !== "taskItem") return true;
    const nested: { from: number; to: number; node: PMNode }[] = [];
    node.forEach((child, offset, index) => {
      if (index > 0 && LIST_TYPES.includes(child.type.name)) {
        nested.push({
          from: pos + 1 + offset,
          to: pos + 1 + offset + child.nodeSize,
          node: child,
        });
      }
    });
    if (nested.length) {
      const sig = nested.map((entry) => signature(entry.node)).join("\u0002");
      out.push({
        key: keyFor(`li:${hashText(sig)}`),
        kind: "list",
        pos,
        node,
        level: 0,
        ranges: nested.map(({ from, to }) => ({ from, to })),
      });
    }
    return true;
  });

  return out.sort((a, b) => a.pos - b.pos);
}

/** Ranges hidden by the folded set. */
export function foldedRanges(doc: PMNode, folded: Set<string>): { from: number; to: number }[] {
  if (!folded.size) return [];
  const ranges: { from: number; to: number }[] = [];
  for (const item of foldablesIn(doc)) {
    if (folded.has(item.key)) ranges.push(...item.ranges);
  }
  return ranges;
}

/**
 * Folded keys whose hidden range contains `pos`. The cursor must never
 * sit in hidden content (blind typing), so the fold plugin drops these
 * keys whenever a transaction lands the selection inside them.
 */
export function foldedKeysContaining(
  doc: PMNode,
  folded: Set<string>,
  pos: number,
): string[] {
  if (!folded.size) return [];
  const hits: string[] = [];
  for (const item of foldablesIn(doc)) {
    if (!folded.has(item.key)) continue;
    if (item.ranges.some((range) => pos > range.from && pos < range.to)) {
      hits.push(item.key);
    }
  }
  return hits;
}

export const foldPluginKey = new PluginKey<Set<string>>("micaFold");

export function makeFoldExtension() {
  return Extension.create({
    name: "micaFold",
    addProseMirrorPlugins() {
      return [
        new Plugin<Set<string>>({
          key: foldPluginKey,
          state: {
            init: () => new Set<string>(),
            apply(tr, value) {
              const meta = tr.getMeta(foldPluginKey) as Set<string> | undefined;
              // An explicit fold/unfold from the overlay wins even if
              // the cursor is inside (the overlay first moves the
              // cursor onto the title row when folding).
              if (meta) return meta;
              if (!value.size || (!tr.selectionSet && !tr.docChanged)) return value;
              const hits = foldedKeysContaining(tr.doc, value, tr.selection.from);
              if (!hits.length) return value;
              const next = new Set(value);
              for (const key of hits) next.delete(key);
              return next;
            },
          },
          props: {
            decorations(state) {
              const folded = foldPluginKey.getState(state) ?? new Set<string>();
              const ranges = foldedRanges(state.doc, folded);
              if (!ranges.length) return DecorationSet.empty;
              return DecorationSet.create(
                state.doc,
                ranges.map((range) =>
                  Decoration.node(range.from, range.to, { class: "mica-fold-hidden" }),
                ),
              );
            },
          },
        }),
      ];
    },
  });
}

// ------------------------------------------------------------- block list
export function topLevelBlocks(doc: PMNode): { pos: number; node: PMNode }[] {
  const blocks: { pos: number; node: PMNode }[] = [];
  doc.forEach((node, offset) => blocks.push({ pos: offset, node }));
  return blocks;
}

// ------------------------------------------------------------- misc pure
/** Nearest top-level block boundary at or before `pos` (Alt-drag restore). */
export function topLevelBoundary(doc: PMNode, pos: number): number {
  let boundary = 0;
  doc.forEach((node, offset) => {
    if (offset <= pos) boundary = offset;
    void node;
  });
  return boundary;
}

const EMOJI_RE =
  /^(\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}\uFE0F?)*)\s+/u;

/** Callout custom emoji convention: `> [!NOTE] 💡 Title` (doc §11). */
export function splitCalloutEmoji(text: string): { emoji: string; rest: string } {
  const match = EMOJI_RE.exec(text);
  if (!match) return { emoji: "", rest: text };
  return { emoji: match[1], rest: text.slice(match[0].length) };
}

export function joinCalloutEmoji(emoji: string, text: string): string {
  return emoji ? (text ? `${emoji} ${text}` : emoji) : text;
}

/** A paragraph holding only italic text directly after code = its caption. */
export function isCaptionParagraph(node: PMNode | null | undefined): boolean {
  if (!node || node.type.name !== "paragraph" || node.childCount !== 1) return false;
  const child = node.firstChild;
  return Boolean(
    child?.isText && child.marks.some((mark) => mark.type.name === "italic"),
  );
}

export function fileKindLabel(target: string): string {
  const ext = target.split(".").pop()?.toLowerCase() ?? "";
  return ext && ext.length <= 5 ? ext.toUpperCase() : "FILE";
}

export function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size < 0) return "";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}
