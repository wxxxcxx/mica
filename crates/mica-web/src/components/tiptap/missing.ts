// Pure helpers + view-state plugins for the replication-doc items that
// batch 3 left unimplemented. Nothing here writes private syntax into the
// file: fold state is localStorage view state, TOC/link-card/file-card
// render from ordinary Markdown, multi-block selection is editor state.
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Node as PMNode } from "@tiptap/pm/model";

// ------------------------------------------------------------ fold state
export type Foldable = {
  key: string;
  kind: "heading" | "list";
  pos: number;
  node: PMNode;
  level: number;
};

export function foldStorageKey(notePath: string): string {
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

/** Headings (fold following blocks) and list items with a nested list. */
export function foldablesIn(doc: PMNode): Foldable[] {
  const out: Foldable[] = [];
  const seen = new Map<string, number>();
  const keyFor = (base: string) => {
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return `${base}#${n}`;
  };
  doc.forEach((node, offset) => {
    if (node.type.name === "heading") {
      const level = Number(node.attrs.level ?? 1);
      out.push({
        key: keyFor(`h${level}:${node.textContent.trim()}`),
        kind: "heading",
        pos: offset,
        node,
        level,
      });
    }
  });
  doc.descendants((node, pos) => {
    if (node.type.name !== "listItem" && node.type.name !== "taskItem") return true;
    let hasNested = false;
    node.forEach((child, _off, index) => {
      if (index > 0 && ["bulletList", "orderedList", "taskList"].includes(child.type.name)) {
        hasNested = true;
      }
    });
    if (hasNested) {
      const first = node.firstChild?.textContent.trim() ?? "";
      out.push({ key: keyFor(`li:${first}`), kind: "list", pos, node, level: 0 });
    }
    return true;
  });
  return out;
}

/** Ranges hidden by the folded set (heading sections + nested lists). */
export function foldedRanges(doc: PMNode, folded: Set<string>): { from: number; to: number }[] {
  if (!folded.size) return [];
  const ranges: { from: number; to: number }[] = [];
  const blocks: { pos: number; node: PMNode }[] = [];
  doc.forEach((node, offset) => blocks.push({ pos: offset, node }));
  for (const item of foldablesIn(doc)) {
    if (!folded.has(item.key)) continue;
    if (item.kind === "heading") {
      const index = blocks.findIndex((b) => b.pos === item.pos);
      for (let i = index + 1; i < blocks.length; i += 1) {
        const next = blocks[i];
        if (
          next.node.type.name === "heading" &&
          Number(next.node.attrs.level ?? 1) <= item.level
        ) {
          break;
        }
        ranges.push({ from: next.pos, to: next.pos + next.node.nodeSize });
      }
    } else {
      item.node.forEach((child, offset, index) => {
        if (index > 0 && ["bulletList", "orderedList", "taskList"].includes(child.type.name)) {
          ranges.push({
            from: item.pos + 1 + offset,
            to: item.pos + 1 + offset + child.nodeSize,
          });
        }
      });
    }
  }
  return ranges;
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
              return meta ?? value;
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

// ----------------------------------------------------- multi-block select
export type MultiRange = { anchor: number; focus: number } | null;
export const multiPluginKey = new PluginKey<MultiRange>("micaMultiBlock");

export function topLevelBlocks(doc: PMNode): { pos: number; node: PMNode }[] {
  const blocks: { pos: number; node: PMNode }[] = [];
  doc.forEach((node, offset) => blocks.push({ pos: offset, node }));
  return blocks;
}

/** Inclusive top-level block span covered by a multi range. */
export function multiSpan(
  doc: PMNode,
  range: MultiRange,
): { from: number; to: number; blocks: { pos: number; node: PMNode }[] } | null {
  if (!range) return null;
  const blocks = topLevelBlocks(doc);
  const lo = Math.min(range.anchor, range.focus);
  const hi = Math.max(range.anchor, range.focus);
  const covered = blocks.filter((b) => b.pos >= lo && b.pos <= hi);
  if (!covered.length) return null;
  return {
    from: covered[0].pos,
    to: covered[covered.length - 1].pos + covered[covered.length - 1].node.nodeSize,
    blocks: covered,
  };
}

export function makeMultiExtension() {
  return Extension.create({
    name: "micaMultiBlock",
    addProseMirrorPlugins() {
      return [
        new Plugin<MultiRange>({
          key: multiPluginKey,
          state: {
            init: () => null,
            apply(tr, value) {
              if (tr.getMeta(multiPluginKey) !== undefined) {
                return tr.getMeta(multiPluginKey) as MultiRange;
              }
              if (tr.docChanged && value) {
                return {
                  anchor: tr.mapping.map(value.anchor),
                  focus: tr.mapping.map(value.focus),
                };
              }
              return value;
            },
          },
          props: {
            decorations(state) {
              const span = multiSpan(state.doc, multiPluginKey.getState(state) ?? null);
              if (!span || span.blocks.length < 2) return DecorationSet.empty;
              return DecorationSet.create(
                state.doc,
                span.blocks.map((b) =>
                  Decoration.node(b.pos, b.pos + b.node.nodeSize, {
                    class: "mica-multi-selected",
                  }),
                ),
              );
            },
          },
        }),
      ];
    },
  });
}

// ------------------------------------------------------------- misc pure
/** Corner-drag table resize: pixel delta -> target row/col counts. */
export function tableResizeTarget(
  rows: number,
  cols: number,
  dx: number,
  dy: number,
  colWidth: number,
  rowHeight: number,
): { rows: number; cols: number } {
  const clamp = (value: number) => Math.min(50, Math.max(1, value));
  return {
    cols: clamp(cols + Math.round(dx / Math.max(24, colWidth))),
    rows: clamp(rows + Math.round(dy / Math.max(18, rowHeight))),
  };
}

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
