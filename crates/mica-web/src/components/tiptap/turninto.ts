// Turn-into conversions: rewrite a block as another block type
// (heading/list/quote/callout/code/math/divider/table) as ProseMirror
// transactions. Split out of blockops.ts; re-exported from there.
import type { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { closeHistory } from "@tiptap/pm/history";
import { NodeRangeSelection } from "@tiptap/extension-node-range";
import type { Fragment, Node as PMNode } from "@tiptap/pm/model";
import { revalidateBlock, type BlockRef } from "./blockops";

export type TurnIntoId =
  | "p" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6"
  | "ul" | "ol" | "todo" | "quote" | "callout" | "code"
  | "math" | "divider" | "table";

type Schema = Editor["schema"];

function calloutNode(schema: Schema, content: PMNode[] | Fragment): PMNode {
  return schema.nodes.callout.create(
    { kind: "NOTE", title: "", inlineBody: false, emoji: "" },
    content,
  );
}

function wrapList(schema: Schema, id: "ul" | "ol" | "todo", paragraphs: PMNode[]): PMNode {
  if (id === "todo") {
    return schema.nodes.taskList.create(
      null,
      paragraphs.map((paragraph) =>
        schema.nodes.taskItem.create({ checked: false }, [paragraph]),
      ),
    );
  }
  const listType = id === "ul" ? schema.nodes.bulletList : schema.nodes.orderedList;
  return listType.create(
    null,
    paragraphs.map((paragraph) => schema.nodes.listItem.create(null, [paragraph])),
  );
}

/** Inline content as plain-text lines, or null when atoms would be lost. */
function inlineTextLines(node: PMNode): string[] | null {
  const lines: string[] = [""];
  let ok = true;
  node.forEach((child) => {
    if (child.isText) lines[lines.length - 1] += child.text ?? "";
    else if (child.type.name === "hardBreak") lines.push("");
    else ok = false;
  });
  return ok ? lines : null;
}

function paragraphsOf(node: PMNode): PMNode[] | null {
  const paragraphs: PMNode[] = [];
  let ok = node.childCount > 0;
  node.forEach((child) => {
    if (child.type.name === "paragraph") paragraphs.push(child);
    else ok = false;
  });
  return ok ? paragraphs : null;
}

/** Item paragraphs of a simple list (one paragraph per item, no nesting). */
function simpleListParagraphs(node: PMNode): PMNode[] | null {
  const paragraphs: PMNode[] = [];
  let ok = node.childCount > 0;
  node.forEach((item) => {
    if (item.childCount === 1 && item.firstChild?.type.name === "paragraph") {
      paragraphs.push(item.firstChild);
    } else ok = false;
  });
  return ok ? paragraphs : null;
}

function textParagraphs(schema: Schema, lines: string[]): PMNode[] {
  return lines.map((line) =>
    schema.nodes.paragraph.create(null, line ? schema.text(line) : undefined),
  );
}

function headingNode(schema: Schema, id: TurnIntoId, paragraph: PMNode): PMNode | null {
  const lines = inlineTextLines(paragraph);
  if (!lines || lines.length !== 1) return null;
  return schema.nodes.heading.create({ level: Number(id[1]) }, paragraph.content);
}

function codeNode(schema: Schema, paragraphs: PMNode[]): PMNode | null {
  const lines: string[] = [];
  for (const paragraph of paragraphs) {
    const own = inlineTextLines(paragraph);
    if (!own) return null;
    lines.push(...own);
  }
  const text = lines.join("\n");
  return schema.nodes.codeBlock.create(null, text ? schema.text(text) : undefined);
}

function mathNode(schema: Schema, paragraphs: PMNode[]): PMNode | null {
  const lines: string[] = [];
  for (const paragraph of paragraphs) {
    const own = inlineTextLines(paragraph);
    if (!own) return null;
    lines.push(...own);
  }
  return schema.nodes.blockMath.create({ latex: lines.join("\n") });
}

/**
 * 2-column table (at least 2 rows): each source paragraph/line lands
 * in the first column of its own row (inline content, marks and
 * atoms preserved), the second column starts empty for the user to
 * fill. A single paragraph therefore becomes a 2x2 table whose
 * header cell holds the original text.
 */
function tableNode(schema: Schema, paragraphs: PMNode[]): PMNode {
  const rows = Math.max(2, paragraphs.length);
  const rowNodes: PMNode[] = [];
  for (let row = 0; row < rows; row += 1) {
    const cellType = row === 0 ? schema.nodes.tableHeader : schema.nodes.tableCell;
    const source = paragraphs[row];
    rowNodes.push(
      schema.nodes.tableRow.create(null, [
        cellType.create(null, [source ?? schema.nodes.paragraph.create()]),
        cellType.create(null, [schema.nodes.paragraph.create()]),
      ]),
    );
  }
  return schema.nodes.table.create(null, rowNodes);
}

/** Divider conversion never discards text: only empty blocks qualify. */
function dividerNode(schema: Schema, paragraphs: PMNode[]): PMNode[] | null {
  const empty =
    paragraphs.length === 1 && paragraphs[0].content.size === 0;
  return empty ? [schema.nodes.horizontalRule.create()] : null;
}

function isHeadingId(id: TurnIntoId): boolean {
  return /^h[1-6]$/.test(id);
}

/**
 * Whole-block "Turn into" replacement, or null when the conversion
 * cannot be done without damaging structure. The previous
 * implementation placed the caret inside the block and ran chain
 * commands, which for a table/list/quote/callout only converted the
 * first inner paragraph and mangled the rest, and for atom blocks
 * (divider, block math, TOC, link card) could throw on the caret
 * placement. Here containers convert as a whole (list type swap,
 * quote<->callout swap, wrap/unwrap of paragraph children) and
 * everything else — tables, atoms, complex nested lists to text,
 * inline atoms to code — is refused so the menu can disable it.
 */
export function turnIntoNodes(schema: Schema, node: PMNode, id: TurnIntoId): PMNode[] | null {
  const name = node.type.name;
  const sameType =
    (id === "p" && name === "paragraph") ||
    (isHeadingId(id) &&
      name === "heading" &&
      node.attrs.level === Number(id[1])) ||
    (id === "ul" && name === "bulletList") ||
    (id === "ol" && name === "orderedList") ||
    (id === "todo" && name === "taskList") ||
    (id === "quote" && name === "blockquote") ||
    (id === "callout" && name === "callout") ||
    (id === "code" && name === "codeBlock") ||
    (id === "math" && name === "blockMath") ||
    (id === "divider" && name === "horizontalRule") ||
    (id === "table" && name === "table");
  if (sameType) return null;

  if (name === "paragraph" || name === "heading") {
    const paragraph = schema.nodes.paragraph.create(null, node.content);
    switch (id) {
      case "p":
        return [paragraph];
      case "h1":
      case "h2":
      case "h3":
      case "h4":
      case "h5":
      case "h6": {
        const heading = headingNode(schema, id, paragraph);
        return heading ? [heading] : null;
      }
      case "ul":
      case "ol":
      case "todo":
        return [wrapList(schema, id, [paragraph])];
      case "quote":
        return [schema.nodes.blockquote.create(null, [paragraph])];
      case "callout":
        return [calloutNode(schema, [paragraph])];
      case "code": {
        const code = codeNode(schema, [paragraph]);
        return code ? [code] : null;
      }
      case "math": {
        const math = mathNode(schema, [paragraph]);
        return math ? [math] : null;
      }
      case "divider":
        return dividerNode(schema, [paragraph]);
      case "table":
        return [tableNode(schema, [paragraph])];
    }
  }

  if (name === "codeBlock") {
    const lines = node.textContent.split("\n");
    switch (id) {
      case "p":
        return textParagraphs(schema, lines);
      case "h1":
      case "h2":
      case "h3":
      case "h4":
      case "h5":
      case "h6": {
        if (lines.length !== 1) return null;
        const heading = headingNode(schema, id, textParagraphs(schema, lines)[0]);
        return heading ? [heading] : null;
      }
      case "ul":
      case "ol":
      case "todo":
        return [wrapList(schema, id, textParagraphs(schema, lines))];
      case "quote":
        return [schema.nodes.blockquote.create(null, [node])];
      case "callout":
        return [calloutNode(schema, [node])];
      case "math":
        return [schema.nodes.blockMath.create({ latex: node.textContent })];
      case "divider":
        return dividerNode(schema, textParagraphs(schema, lines));
      case "table":
        return [tableNode(schema, textParagraphs(schema, lines))];
      default:
        return null;
    }
  }

  if (name === "bulletList" || name === "orderedList" || name === "taskList") {
    switch (id) {
      case "ul":
      case "ol":
      case "todo": {
        // Swap the list type, preserving every item's full content
        // (nested lists included); only the top level changes type.
        const items: PMNode[] = [];
        node.forEach((item) => {
          items.push(
            id === "todo"
              ? schema.nodes.taskItem.create(
                  { checked: Boolean(item.attrs.checked) },
                  item.content,
                )
              : schema.nodes.listItem.create(null, item.content),
          );
        });
        const listType =
          id === "ul"
            ? schema.nodes.bulletList
            : id === "ol"
              ? schema.nodes.orderedList
              : schema.nodes.taskList;
        return [listType.create(null, items)];
      }
      case "quote":
        return [schema.nodes.blockquote.create(null, [node])];
      case "callout":
        return [calloutNode(schema, [node])];
      case "p":
      case "h1":
      case "h2":
      case "h3":
      case "h4":
      case "h5":
      case "h6":
      case "code":
      case "math":
      case "divider":
      case "table": {
        const paragraphs = simpleListParagraphs(node);
        if (!paragraphs) return null;
        if (id === "p") return paragraphs;
        if (id === "code") {
          const code = codeNode(schema, paragraphs);
          return code ? [code] : null;
        }
        if (id === "math") {
          const math = mathNode(schema, paragraphs);
          return math ? [math] : null;
        }
        if (id === "divider") return dividerNode(schema, paragraphs);
        if (id === "table") return [tableNode(schema, paragraphs)];
        if (paragraphs.length !== 1) return null;
        const heading = headingNode(schema, id, paragraphs[0]);
        return heading ? [heading] : null;
      }
    }
  }

  if (name === "blockquote" || name === "callout") {
    switch (id) {
      case "quote":
        return [schema.nodes.blockquote.create(null, node.content)];
      case "callout":
        return [calloutNode(schema, node.content)];
      case "p":
      case "h1":
      case "h2":
      case "h3":
      case "h4":
      case "h5":
      case "h6":
      case "ul":
      case "ol":
      case "todo":
      case "code":
      case "math":
      case "divider":
      case "table": {
        const paragraphs = paragraphsOf(node);
        if (!paragraphs) return null;
        if (id === "p") return paragraphs;
        if (id === "ul" || id === "ol" || id === "todo") return [wrapList(schema, id, paragraphs)];
        if (id === "code") {
          const code = codeNode(schema, paragraphs);
          return code ? [code] : null;
        }
        if (id === "math") {
          const math = mathNode(schema, paragraphs);
          return math ? [math] : null;
        }
        if (id === "divider") return dividerNode(schema, paragraphs);
        if (id === "table") return [tableNode(schema, paragraphs)];
        if (paragraphs.length !== 1) return null;
        const heading = headingNode(schema, id, paragraphs[0]);
        return heading ? [heading] : null;
      }
    }
  }

  if (name === "blockMath") {
    // The LaTeX source is plain text, so it converts like code lines.
    const lines = String(node.attrs.latex ?? "").split("\n");
    const paragraphs = textParagraphs(schema, lines);
    switch (id) {
      case "p":
        return paragraphs;
      case "h1":
      case "h2":
      case "h3":
      case "h4":
      case "h5":
      case "h6": {
        if (lines.length !== 1) return null;
        const heading = headingNode(schema, id, paragraphs[0]);
        return heading ? [heading] : null;
      }
      case "ul":
      case "ol":
      case "todo":
        return [wrapList(schema, id, paragraphs)];
      case "quote":
        return [schema.nodes.blockquote.create(null, paragraphs)];
      case "callout":
        return [calloutNode(schema, paragraphs)];
      case "code": {
        const code = codeNode(schema, paragraphs);
        return code ? [code] : null;
      }
      case "divider":
        return dividerNode(schema, paragraphs);
      case "table":
        return [tableNode(schema, paragraphs)];
      default:
        return null;
    }
  }

  if (name === "horizontalRule") {
    // A divider carries no text; every target starts empty.
    const empty = schema.nodes.paragraph.create();
    switch (id) {
      case "p":
        return [empty];
      case "h1":
      case "h2":
      case "h3":
      case "h4":
      case "h5":
      case "h6": {
        const heading = headingNode(schema, id, empty);
        return heading ? [heading] : null;
      }
      case "ul":
      case "ol":
      case "todo":
        return [wrapList(schema, id, [empty])];
      case "quote":
        return [schema.nodes.blockquote.create(null, [empty])];
      case "callout":
        return [calloutNode(schema, [empty])];
      case "code":
        return [schema.nodes.codeBlock.create()];
      case "math":
        return [schema.nodes.blockMath.create({ latex: "" })];
      case "table":
        return [tableNode(schema, [empty])];
      default:
        return null;
    }
  }

  // Tables and other atom blocks (TOC, link card, standalone
  // embed): no safe whole-block conversion.
  return null;
}

/** Whether the menu should offer this conversion for the block. */
export function canTurnInto(schema: Schema, node: PMNode, id: TurnIntoId): boolean {
  try {
    return turnIntoNodes(schema, node, id) !== null;
  } catch {
    return false;
  }
}

export function turnInto(editor: Editor, captured: BlockRef, id: TurnIntoId): boolean {
  const block = revalidateBlock(editor, captured);
  if (!block) return false;
  try {
    const replacement = turnIntoNodes(editor.schema, block.node, id);
    if (!replacement) return false;
    const tr = editor.state.tr.replaceWith(
      block.pos,
      block.pos + block.node.nodeSize,
      replacement,
    );
    // Atom results (divider, block math) have no caret inside:
    // select the node itself so Enter/Delete act on it at once.
    if (replacement.length === 1 && replacement[0].isAtom) {
      tr.setSelection(NodeSelection.create(tr.doc, block.pos));
    } else {
      tr.setSelection(
        TextSelection.near(tr.doc.resolve(Math.min(block.pos + 1, tr.doc.content.size))),
      );
    }
    editor.view.dispatch(tr);
    editor.view.focus();
    return true;
  } catch {
    return false;
  }
}

export type TurnIntoBlocksResult = { converted: number; skipped: number };

/**
 * Batch "Turn into" for a block-range selection: every convertible
 * block converts in ONE transaction (one undo), blocks that cannot
 * convert safely (table, atom, non-empty divider target, ...) are
 * left untouched and counted as skipped so the caller can tell the
 * user instead of silently half-applying. The resulting span stays
 * block-selected. Returns null when nothing could convert or the
 * captured blocks no longer match the document.
 */
export function turnIntoBlocks(
  editor: Editor,
  captured: BlockRef[],
  id: TurnIntoId,
): TurnIntoBlocksResult | null {
  if (!captured.length) return null;
  // Captured blocks must still be the contiguous top-level span they
  // were captured as; otherwise positions cannot be trusted.
  const sorted = [...captured].sort((a, b) => a.pos - b.pos);
  const { doc } = editor.state;
  let expected = sorted[0].pos;
  for (const block of sorted) {
    if (block.pos !== expected) return null;
    const atPos = doc.nodeAt(block.pos);
    if (!atPos || !atPos.eq(block.node)) return null;
    expected += block.node.nodeSize;
  }
  const replacements = sorted.map((block) => {
    try {
      return turnIntoNodes(editor.schema, block.node, id);
    } catch {
      return null;
    }
  });
  const converted = replacements.filter(Boolean).length;
  if (!converted) return null;
  try {
    const tr = editor.state.tr;
    // Replace back to front so earlier positions stay valid.
    for (let i = sorted.length - 1; i >= 0; i -= 1) {
      const replacement = replacements[i];
      if (!replacement) continue;
      tr.replaceWith(sorted[i].pos, sorted[i].pos + sorted[i].node.nodeSize, replacement);
    }
    const from = sorted[0].pos;
    const to = tr.mapping.map(expected);
    tr.setSelection(NodeRangeSelection.create(tr.doc, from, to, 0));
    editor.view.dispatch(closeHistory(tr));
    editor.view.dispatch(closeHistory(editor.state.tr));
    editor.view.focus();
    return { converted, skipped: sorted.length - converted };
  } catch {
    return null;
  }
}

/** Whether a batch turn would convert at least one of the blocks. */
export function canTurnIntoBlocks(
  schema: Schema,
  blocks: BlockRef[],
  id: TurnIntoId,
): boolean {
  return blocks.some((block) => canTurnInto(schema, block.node, id));
}
