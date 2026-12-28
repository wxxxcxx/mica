// P2 Turn into completion (H4-H6 / Equation / Divider / Table,
// batch turn) + external-link hover/click policy.
import { describe, expect, test } from "bun:test";
import { MarkdownManager } from "@tiptap/markdown";
import { getSchema, type Editor } from "@tiptap/core";
import { EditorState, type Transaction } from "@tiptap/pm/state";
import { history, undo } from "@tiptap/pm/history";
import { buildExtensions, type TiptapEditorProps } from "../src/components/tiptap/TiptapEditor";
import type { CtxRef } from "../src/components/tiptap/extensions";
import {
  canTurnInto,
  canTurnIntoBlocks,
  turnInto,
  turnIntoBlocks,
  type BlockRef,
} from "../src/components/tiptap/blockops";
import { linkClickOpens, linkRangeAt } from "../src/components/tiptap/linkhover";
import { SLASH_ITEMS, slashAllowedInContext } from "../src/lib/slash";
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

describe("Turn into H4-H6", () => {
  test("paragraph to h4/h5/h6 and back, markdown round-trips", () => {
    for (const [id, level] of [["h4", 4], ["h5", 5], ["h6", 6]] as const) {
      const editor = fakeEditor("Title");
      expect(turnInto(editor, blocks(editor)[0], id)).toBe(true);
      expect(blocks(editor)[0].node.type.name).toBe("heading");
      expect(blocks(editor)[0].node.attrs.level).toBe(level);
      expect(md(editor)).toBe(`${"#".repeat(level)} Title`);
      // Same level disabled; other levels allowed.
      expect(canTurnInto(schema, blocks(editor)[0].node, id)).toBe(false);
      expect(turnInto(editor, blocks(editor)[0], "p")).toBe(true);
      expect(md(editor)).toBe("Title");
    }
  });
  test("slash catalogue and contexts include h4-h6", () => {
    for (const id of ["h4", "h5", "h6"]) {
      expect(SLASH_ITEMS.some((item) => item.id === id)).toBe(true);
      expect(slashAllowedInContext(id, "top")).toBe(true);
      expect(slashAllowedInContext(id, "callout")).toBe(true);
      expect(slashAllowedInContext(id, "quote")).toBe(true);
      expect(slashAllowedInContext(id, "cell")).toBe(false);
    }
  });
});

describe("Turn into Equation / Divider / Table", () => {
  test("paragraph to equation keeps text as LaTeX; equation back to paragraph/code", () => {
    const editor = fakeEditor("x^2 + y^2");
    expect(turnInto(editor, blocks(editor)[0], "math")).toBe(true);
    expect(blocks(editor)[0].node.type.name).toBe("blockMath");
    expect(blocks(editor)[0].node.attrs.latex).toBe("x^2 + y^2");
    expect(canTurnInto(schema, blocks(editor)[0].node, "math")).toBe(false);
    expect(turnInto(editor, blocks(editor)[0], "p")).toBe(true);
    expect(md(editor)).toBe("x^2 + y^2");
  });
  test("paragraph with inline atom refuses equation, allows table (atom preserved)", () => {
    const editor = fakeEditor("see [[Note]]");
    expect(canTurnInto(schema, blocks(editor)[0].node, "math")).toBe(false);
    expect(turnInto(editor, blocks(editor)[0], "table")).toBe(true);
    expect(md(editor)).toContain("[[Note]]");
  });
  test("divider only from empty blocks; divider to paragraph/table/math", () => {
    const editor = fakeEditor("text");
    expect(canTurnInto(schema, blocks(editor)[0].node, "divider")).toBe(false);
    expect(turnInto(editor, blocks(editor)[0], "divider")).toBe(false);
    expect(md(editor)).toBe("text");

    const empty = fakeEditor("a\n\n\n\nb");
    const blank = blocks(empty).find((b) => b.node.content.size === 0);
    expect(blank).toBeDefined();
    expect(turnInto(empty, blank as BlockRef, "divider")).toBe(true);
    expect(blocks(empty).some((b) => b.node.type.name === "horizontalRule")).toBe(true);

    const divider = fakeEditor("---");
    expect(canTurnInto(schema, blocks(divider)[0].node, "divider")).toBe(false);
    expect(turnInto(divider, blocks(divider)[0], "p")).toBe(true);
    expect(blocks(divider)[0].node.type.name).toBe("paragraph");
  });
  test("paragraph to table is 2x2 with original text in header cell", () => {
    const editor = fakeEditor("hello");
    expect(turnInto(editor, blocks(editor)[0], "table")).toBe(true);
    const table = blocks(editor)[0].node;
    expect(table.type.name).toBe("table");
    expect(table.childCount).toBe(2);
    expect(table.child(0).childCount).toBe(2);
    expect(table.child(0).child(0).type.name).toBe("tableHeader");
    expect(table.child(0).child(0).textContent).toBe("hello");
    expect(table.child(0).child(1).textContent).toBe("");
    expect(table.child(1).child(0).textContent).toBe("");
    expect(md(editor)).toContain("hello");
    expect(canTurnInto(schema, table, "table")).toBe(false);
    // Table as source still refuses (structure would be lost).
    expect(canTurnInto(schema, table, "p")).toBe(false);
  });
  test("list/quote to table: one row per item/paragraph, first column filled", () => {
    const list = fakeEditor("- one\n- two\n- three");
    expect(turnInto(list, blocks(list)[0], "table")).toBe(true);
    const table = blocks(list)[0].node;
    expect(table.childCount).toBe(3);
    expect(table.child(0).child(0).textContent).toBe("one");
    expect(table.child(2).child(0).textContent).toBe("three");

    const quote = fakeEditor("> one\n>\n> two");
    expect(turnInto(quote, blocks(quote)[0], "math")).toBe(true);
    expect(blocks(quote)[0].node.attrs.latex).toBe("one\ntwo");
  });
  test("code to equation/table keeps lines", () => {
    const editor = fakeEditor("```\na=1\nb=2\n```");
    expect(turnInto(editor, blocks(editor)[0], "math")).toBe(true);
    expect(blocks(editor)[0].node.attrs.latex).toBe("a=1\nb=2");
  });
});

describe("batch Turn into", () => {
  test("converts all convertible in one undo step, keeps selection span", () => {
    const editor = fakeEditor("a\n\nb\n\nc");
    const result = turnIntoBlocks(editor, blocks(editor), "h4");
    expect(result).toEqual({ converted: 3, skipped: 0 });
    expect(md(editor)).toBe("#### a\n\n#### b\n\n#### c");
    const dispatch = (tr: Transaction) => editor.view.dispatch(tr);
    expect(undo(editor.state, dispatch)).toBe(true);
    expect(md(editor)).toBe("a\n\nb\n\nc");
  });
  test("mixed selection: convertible convert, others kept and counted", () => {
    const editor = fakeEditor("a\n\n| x | y |\n| --- | --- |\n| 1 | 2 |\n\nb");
    expect(canTurnIntoBlocks(schema, blocks(editor), "ul")).toBe(true);
    const result = turnIntoBlocks(editor, blocks(editor), "ul");
    expect(result).toEqual({ converted: 2, skipped: 1 });
    expect(blocks(editor)[1].node.type.name).toBe("table");
    expect(md(editor)).toContain("- a");
    expect(md(editor)).toContain("- b");
  });
  test("nothing convertible returns null and leaves doc untouched", () => {
    const editor = fakeEditor("| x | y |\n| --- | --- |\n| 1 | 2 |");
    const before = md(editor);
    expect(turnIntoBlocks(editor, blocks(editor), "p")).toBeNull();
    expect(md(editor)).toBe(before);
  });
  test("stale captured blocks are refused", () => {
    const editor = fakeEditor("a\n\nb");
    const captured = blocks(editor);
    editor.view.dispatch(
      editor.state.tr.insert(0, schema.nodes.paragraph.create(null, schema.text("head"))),
    );
    expect(turnIntoBlocks(editor, captured, "h2")).toBeNull();
  });
});

describe("link hover/click policy", () => {
  test("plain click places caret, Mod/middle click opens", () => {
    expect(linkClickOpens({})).toBe(false);
    expect(linkClickOpens({ button: 0 })).toBe(false);
    expect(linkClickOpens({ metaKey: true })).toBe(true);
    expect(linkClickOpens({ ctrlKey: true })).toBe(true);
    expect(linkClickOpens({ button: 1 })).toBe(true);
  });
  test("linkRangeAt finds the contiguous same-href range", () => {
    const editor = fakeEditor("see [docs](https://example.com) end");
    const doc = editor.state.doc;
    let pos = -1;
    doc.descendants((node, at) => {
      if (pos < 0 && node.isText && node.text === "docs") pos = at;
      return pos < 0;
    });
    const range = linkRangeAt(doc, pos + 1);
    expect(range?.href).toBe("https://example.com");
    expect(doc.textBetween(range?.from ?? 0, range?.to ?? 0)).toBe("docs");
    expect(linkRangeAt(doc, 1)).toBeNull();
  });
});
