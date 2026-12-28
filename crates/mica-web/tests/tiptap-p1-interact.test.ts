// P1 editor-interaction regressions (2026-12-27 review): Shift+Arrow
// block-range anchor shrink, block copy Markdown (atoms), captured
// multi-block cut, whole-block Turn into (no first-paragraph damage,
// no atom RangeError), async node revalidation, right-click menu
// positioning for tables/lists, and Alt-drag copy as one transaction.
import { describe, expect, test } from "bun:test";
import { MarkdownManager } from "@tiptap/markdown";
import { getSchema, type Editor } from "@tiptap/core";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { history, undo } from "@tiptap/pm/history";
import { buildExtensions, type TiptapEditorProps } from "../src/components/tiptap/TiptapEditor";
import type { CtxRef } from "../src/components/tiptap/extensions";
import {
  blockAt,
  blocksMarkdown,
  canTurnInto,
  currentListItem,
  dropBoundary,
  ensureMenuSelection,
  insertBlocksCopy,
  revalidateNode,
  tableAt,
  turnInto,
  type BlockRef,
  type TurnIntoId,
} from "../src/components/tiptap/blockops";
import {
  deleteCapturedBlocks,
  selectedBlocks,
  setBlockRangeSelection,
  shiftBlockRangeSelection,
} from "../src/components/tiptap/selection";
import { topLevelBlocks } from "../src/components/tiptap/missing";

const ctxRef = {
  current: {
    lang: "en",
    allNotes: [],
    attachments: [],
    onWiki: () => undefined,
    onOpenTag: () => undefined,
    isWikiResolved: () => true,
    wikiComplete: true,
    uploadFiles: async () => [],
    onToast: () => undefined,
    loadNotePreview: async () => null,
  },
} as unknown as CtxRef;

const props = {
  lang: "en",
  prefs: { spellcheck: false, wikiComplete: true },
  notePath: "test.md",
  value: "",
  allNotes: [],
  attachments: [],
  onChange: () => undefined,
  onWiki: () => undefined,
  onOpenTag: () => undefined,
  isWikiResolved: () => true,
  uploadFiles: async () => [],
  onToast: () => undefined,
} as unknown as TiptapEditorProps;

const extensions = buildExtensions(props, ctxRef);
const schema = getSchema(extensions);
const manager = new MarkdownManager({
  extensions,
  indentation: { style: "space", size: 2 },
});

/** Minimal Editor stand-in: real schema/doc/history, no DOM. */
function fakeEditor(markdown: string) {
  const doc = schema.nodeFromJSON(manager.parse(markdown));
  let state = EditorState.create({ schema, doc, plugins: [history()] });
  const editor = {
    schema,
    markdown: manager,
    get state() {
      return state;
    },
    view: {
      dispatch(tr: Transaction) {
        state = state.apply(tr);
      },
      focus() {},
    },
  };
  return editor as unknown as Editor & { state: EditorState };
}

const md = (editor: Editor) =>
  manager.serialize(editor.state.doc.toJSON()).replace(/\n+$/, "");
const blocks = (editor: Editor): BlockRef[] => topLevelBlocks(editor.state.doc);
const texts = (editor: Editor) => blocks(editor).map((block) => block.node.textContent);
const selectedTexts = (editor: Editor) =>
  selectedBlocks(editor).map((block) => block.node.textContent);

function imageRef(editor: Editor): { pos: number; node: BlockRef["node"] } {
  let found: { pos: number; node: BlockRef["node"] } | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (!found && node.type.name === "image") found = { pos, node };
    return !found;
  });
  if (!found) throw new Error("no image");
  return found;
}

function textPos(editor: Editor, text: string): number {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (found < 0 && node.isText && node.text === text) found = pos;
    return found < 0;
  });
  if (found < 0) throw new Error(`text not found: ${text}`);
  return found;
}

// ------------------------------------------------------------------ P1-3
describe("Shift+Arrow shrinks toward the anchor", () => {
  test("extend, shrink, extend the other way, shrink back", () => {
    const editor = fakeEditor("a\n\nb\n\nc\n\nd");
    const b = blocks(editor)[1];
    setBlockRangeSelection(editor, b.pos, b.pos + b.node.nodeSize);
    expect(selectedTexts(editor)).toEqual(["b"]);

    shiftBlockRangeSelection(editor, 1);
    expect(selectedTexts(editor)).toEqual(["b", "c"]);
    // Reversing shrinks to the anchor instead of growing upward.
    shiftBlockRangeSelection(editor, -1);
    expect(selectedTexts(editor)).toEqual(["b"]);
    shiftBlockRangeSelection(editor, -1);
    expect(selectedTexts(editor)).toEqual(["a", "b"]);
    // Anchor is still b: Down shrinks, it does not extend to c.
    shiftBlockRangeSelection(editor, 1);
    expect(selectedTexts(editor)).toEqual(["b"]);
    shiftBlockRangeSelection(editor, 1);
    expect(selectedTexts(editor)).toEqual(["b", "c"]);
    // At the document edge the range stays put.
    shiftBlockRangeSelection(editor, 1);
    expect(selectedTexts(editor)).toEqual(["b", "c", "d"]);
    shiftBlockRangeSelection(editor, 1);
    expect(selectedTexts(editor)).toEqual(["b", "c", "d"]);
  });
});

// ------------------------------------------------------------------ P1-5
describe("block-range copy payload is Markdown", () => {
  test("wiki links and embeds survive", () => {
    const editor = fakeEditor("see [[Note]] here\n\n![[img.png]]\n\nplain");
    const payload = blocksMarkdown(editor, blocks(editor).slice(0, 2));
    expect(payload).toContain("[[Note]]");
    expect(payload).toContain("![[img.png]]");
  });
});

// ------------------------------------------------------------------ P1-7
describe("captured multi-block cut deletes the captured blocks", () => {
  test("selection moved meanwhile: captured blocks still go, others stay", () => {
    const editor = fakeEditor("a\n\nb\n\nc\n\nd");
    const captured = blocks(editor).slice(1, 3);
    const a = blocks(editor)[0];
    setBlockRangeSelection(editor, a.pos, a.pos + a.node.nodeSize);
    expect(deleteCapturedBlocks(editor, captured)).toBe(true);
    expect(texts(editor)).toEqual(["a", "d"]);
  });

  test("a captured block edited meanwhile aborts the delete", () => {
    const editor = fakeEditor("a\n\nb\n\nc");
    const captured = blocks(editor).slice(1, 3);
    const b = blocks(editor)[1];
    editor.view.dispatch(
      editor.state.tr.replaceWith(
        b.pos,
        b.pos + b.node.nodeSize,
        schema.nodes.paragraph.create(null, schema.text("b edited")),
      ),
    );
    expect(deleteCapturedBlocks(editor, captured)).toBe(false);
    expect(texts(editor)).toEqual(["a", "b edited", "c"]);
  });
});

describe("async node revalidation (replace image)", () => {
  test("shifted image is found at its new pos", () => {
    const editor = fakeEditor("![alt](a.png)\n\ntail");
    const { pos, node: image } = imageRef(editor);
    editor.view.dispatch(
      editor.state.tr.insert(0, schema.nodes.paragraph.create(null, schema.text("head"))),
    );
    const fresh = revalidateNode(editor, pos, image);
    expect(fresh).not.toBeNull();
    expect(fresh?.pos).toBeGreaterThan(pos);
    expect(fresh?.node.attrs.src).toBe("a.png");
  });

  test("a different node at the old pos is not rewritten", () => {
    const editor = fakeEditor("![alt](a.png)\n\ntail");
    const { pos, node: image } = imageRef(editor);
    const other = fakeEditor("![alt](other.png)");
    const otherImage = imageRef(other).node;
    editor.view.dispatch(editor.state.tr.replaceWith(pos, pos + image.nodeSize, otherImage));
    expect(revalidateNode(editor, pos, image)).toBeNull();
  });

  test("identical duplicates after a shift are ambiguous", () => {
    const editor = fakeEditor("![alt](a.png)\n\n![alt](a.png)");
    const { pos, node: image } = imageRef(editor);
    editor.view.dispatch(
      editor.state.tr.insert(0, schema.nodes.paragraph.create(null, schema.text("head"))),
    );
    expect(revalidateNode(editor, pos, image)).toBeNull();
  });
});

// ------------------------------------------------------------------ P1-2
describe("menu positioning targets the right-clicked cell/item", () => {
  test("table row/col come from the clicked cell, not the caret", () => {
    const editor = fakeEditor("| a | b |\n| --- | --- |\n| c | d |");
    // Caret starts in the first cell; right-click lands on "d".
    const table = blocks(editor)[0];
    ensureMenuSelection(editor, table, textPos(editor, "d"));
    const ref = tableAt(editor);
    expect(ref?.row).toBe(1);
    expect(ref?.col).toBe(1);
    expect(tableAt(editor, textPos(editor, "c"))?.col).toBe(0);
  });

  test("list item comes from the clicked item, not the caret", () => {
    const editor = fakeEditor("- one\n- two\n- three");
    const list = blocks(editor)[0];
    ensureMenuSelection(editor, list, textPos(editor, "three"));
    expect(currentListItem(editor)?.index).toBe(2);
    expect(currentListItem(editor, textPos(editor, "two"))?.index).toBe(1);
  });

  test("an existing selection covering the click is preserved", () => {
    const editor = fakeEditor("hello world\n\nnext");
    const first = blocks(editor)[0];
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1, 6)),
    );
    ensureMenuSelection(editor, first, 3);
    expect(editor.state.selection.from).toBe(1);
    expect(editor.state.selection.to).toBe(6);
  });
});

// ------------------------------------------------------------------ P1-6
describe("Alt-drag copy is a single transaction", () => {
  test("one undo removes the copy and nothing else", () => {
    const editor = fakeEditor("a\n\nb");
    const a = blocks(editor)[0];
    const content = editor.state.doc.slice(a.pos, a.pos + a.node.nodeSize).content;
    const at = dropBoundary(editor.state.doc, blocks(editor)[1].pos + 1, true);
    expect(at).toBe(editor.state.doc.content.size);
    expect(insertBlocksCopy(editor, content, at)).toBe(true);
    expect(texts(editor)).toEqual(["a", "b", "a"]);
    const dispatch = (tr: Transaction) => editor.view.dispatch(tr);
    expect(undo(editor.state, dispatch)).toBe(true);
    expect(texts(editor)).toEqual(["a", "b"]);
  });

  test("drop boundary before/after the hovered block", () => {
    const editor = fakeEditor("a\n\nbb\n\nc");
    const bb = blocks(editor)[1];
    expect(dropBoundary(editor.state.doc, bb.pos + 1, false)).toBe(bb.pos);
    expect(dropBoundary(editor.state.doc, bb.pos + 1, true)).toBe(bb.pos + bb.node.nodeSize);
  });
});

// ------------------------------------------------------------------ P1-8
describe("Turn into converts whole blocks or refuses", () => {
  const allIds: TurnIntoId[] = ["p", "h1", "h2", "h3", "ul", "ol", "todo", "quote", "callout", "code"];

  test("table: every conversion refused, document untouched", () => {
    const editor = fakeEditor("| a | b |\n| --- | --- |\n| c | d |");
    const before = md(editor);
    for (const id of allIds) {
      expect(canTurnInto(schema, blocks(editor)[0].node, id)).toBe(false);
      expect(turnInto(editor, blocks(editor)[0], id)).toBe(false);
    }
    expect(md(editor)).toBe(before);
  });

  test("atom blocks: TOC refused without throwing; divider/math convert", () => {
    // P2: divider (no text) and block math (LaTeX source text) have
    // safe whole-block conversions; TOC/link-card style atoms do not.
    const toc = fakeEditor("before\n\n[[toc]]\n\nafter");
    const tocBlock = blocks(toc)[1];
    for (const id of allIds) {
      expect(() => turnInto(toc, tocBlock, id)).not.toThrow();
      expect(turnInto(toc, tocBlock, id)).toBe(false);
    }
    expect(texts(toc)).toContain("before");
    expect(texts(toc)).toContain("after");

    const math = fakeEditor("before\n\n$$\nx^2\n$$\n\nafter");
    expect(turnInto(math, blocks(math)[1], "p")).toBe(true);
    expect(texts(math)).toContain("x^2");

    const divider = fakeEditor("before\n\n---\n\nafter");
    expect(turnInto(divider, blocks(divider)[1], "p")).toBe(true);
    expect(texts(divider)).toContain("before");
    expect(texts(divider)).toContain("after");
  });

  test("list converts as a whole: type swap, wrap, unwrap", () => {
    const toOl = fakeEditor("- one\n- two");
    expect(turnInto(toOl, blocks(toOl)[0], "ol")).toBe(true);
    expect(md(toOl)).toBe("1. one\n2. two");

    const toQuote = fakeEditor("- one\n- two");
    expect(turnInto(toQuote, blocks(toQuote)[0], "quote")).toBe(true);
    expect(md(toQuote)).toContain("> - one");
    expect(md(toQuote)).toContain("> - two");

    const toP = fakeEditor("- one\n- two");
    expect(turnInto(toP, blocks(toP)[0], "p")).toBe(true);
    expect(texts(toP)).toEqual(["one", "two"]);
    expect(blocks(toP).every((block) => block.node.type.name === "paragraph")).toBe(true);
  });

  test("nested list: type swap keeps nesting, text conversion refused", () => {
    const editor = fakeEditor("- one\n  - nested\n- two");
    expect(canTurnInto(schema, blocks(editor)[0].node, "p")).toBe(false);
    expect(turnInto(editor, blocks(editor)[0], "todo")).toBe(true);
    expect(md(editor)).toContain("- [ ] one");
    expect(md(editor)).toContain("nested");
    expect(md(editor)).toContain("- [ ] two");
  });

  test("quote/callout unwrap all paragraphs, not just the first", () => {
    const quote = fakeEditor("> one\n>\n> two");
    expect(turnInto(quote, blocks(quote)[0], "ul")).toBe(true);
    expect(md(quote)).toBe("- one\n- two");

    const callout = fakeEditor("> [!NOTE]\n> one\n>\n> two");
    expect(blocks(callout)[0].node.type.name).toBe("callout");
    expect(turnInto(callout, blocks(callout)[0], "p")).toBe(true);
    expect(texts(callout)).toEqual(["one", "two"]);

    const toCallout = fakeEditor("> one\n>\n> two");
    expect(turnInto(toCallout, blocks(toCallout)[0], "callout")).toBe(true);
    expect(blocks(toCallout)[0].node.type.name).toBe("callout");
    expect(texts(toCallout)).toEqual(["onetwo"]);
  });

  test("paragraph with inline atoms refuses code, allows list", () => {
    const editor = fakeEditor("see [[Note]]");
    expect(canTurnInto(schema, blocks(editor)[0].node, "code")).toBe(false);
    expect(turnInto(editor, blocks(editor)[0], "ul")).toBe(true);
    expect(md(editor)).toBe("- see [[Note]]");
  });

  test("same-type conversion is disabled, heading to todo works", () => {
    const editor = fakeEditor("## Title");
    expect(canTurnInto(schema, blocks(editor)[0].node, "h2")).toBe(false);
    expect(turnInto(editor, blocks(editor)[0], "todo")).toBe(true);
    expect(md(editor)).toBe("- [ ] Title");
  });

  test("blockAt sanity for menu targets", () => {
    const editor = fakeEditor("a\n\nb");
    // A block start resolves to that block with the "after" bias;
    // the default pointer bias gives the seam to the block above.
    expect(blockAt(editor, blocks(editor)[1].pos, "after")?.node.textContent).toBe("b");
    expect(blockAt(editor, blocks(editor)[1].pos)?.node.textContent).toBe("a");
  });
});
