// Tab handling (AFFiNE §2.11/2.16/2.17): code block stock
// indentation config, paragraph one-level indent that round-trips
// through Markdown, and the low-priority fallback swallowing Tab
// everywhere the stock owners (code/list/table/menus) decline, so
// focus never leaves the editor. Stock sink/cell-jump behaviour
// itself is exercised in the headless browser check; here the
// fallback is called directly, as it runs after they decline.
import { describe, expect, test } from "bun:test";
import { MarkdownManager } from "@tiptap/markdown";
import { getSchema, type Editor } from "@tiptap/core";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { history } from "@tiptap/pm/history";
import { buildExtensions, type TiptapEditorProps } from "../src/components/tiptap/TiptapEditor";
import type { CtxRef } from "../src/components/tiptap/extensions";
import { handleTabFallback } from "../src/components/tiptap/keymap";
import { setBlockRangeSelection } from "../src/components/tiptap/selection";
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
    isEditable: true,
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
const roundTrip = (src: string) =>
  manager.serialize(manager.parse(src)).replace(/\n+$/, "");

function setCaret(editor: Editor & { state: EditorState }, pos: number, to = pos) {
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos, to)),
  );
}

/** Doc pos of the first occurrence of `text` (start of the text node). */
function textPos(editor: Editor, text: string): number {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (found < 0 && node.isText && node.text?.includes(text)) {
      found = pos + (node.text?.indexOf(text) ?? 0);
    }
    return found < 0;
  });
  if (found < 0) throw new Error(`text not found: ${text}`);
  return found;
}

describe("code block Tab config (stock)", () => {
  test("enableTabIndentation with 2-space tabSize", () => {
    const codeBlock = extensions.find((ext) => ext.name === "codeBlock");
    expect(codeBlock).toBeDefined();
    const options = (codeBlock as unknown as { options: Record<string, unknown> }).options;
    expect(options.enableTabIndentation).toBe(true);
    expect(options.tabSize).toBe(2);
  });
});

describe("paragraph Tab indent", () => {
  test("Tab indents one level and round-trips; second Tab caps, Shift-Tab removes", () => {
    const editor = fakeEditor("hello world");
    setCaret(editor, textPos(editor, "world"));
    expect(handleTabFallback(editor, 1)).toBe(true);
    expect(md(editor)).toBe("  hello world");
    // The saved form re-parses to the same paragraph (no code block).
    expect(roundTrip(md(editor))).toBe("  hello world");
    expect(editor.state.doc.firstChild?.type.name).toBe("paragraph");
    // Caret stayed with its text.
    expect(editor.state.selection.from).toBe(textPos(editor, "world"));

    // Capped at one level: 4 leading spaces would re-parse as code.
    expect(handleTabFallback(editor, 1)).toBe(true);
    expect(md(editor)).toBe("  hello world");

    expect(handleTabFallback(editor, -1)).toBe(true);
    expect(md(editor)).toBe("hello world");
    // Nothing left to remove: still swallowed, no focus jump.
    expect(handleTabFallback(editor, -1)).toBe(true);
    expect(md(editor)).toBe("hello world");
  });

  test("caret at paragraph start stays in front of the text", () => {
    const editor = fakeEditor("hello");
    setCaret(editor, 1);
    handleTabFallback(editor, 1);
    expect(md(editor)).toBe("  hello");
    expect(editor.state.selection.from).toBe(3);
    handleTabFallback(editor, -1);
    expect(md(editor)).toBe("hello");
    expect(editor.state.selection.from).toBe(1);
  });

  test("selection spanning paragraphs indents each; heading untouched", () => {
    const editor = fakeEditor("# Title\n\none\n\ntwo");
    const from = textPos(editor, "Title");
    const to = textPos(editor, "two") + 3;
    setCaret(editor, from, to);
    expect(handleTabFallback(editor, 1)).toBe(true);
    expect(md(editor)).toBe("# Title\n\n  one\n\n  two");
    expect(roundTrip(md(editor))).toBe("# Title\n\n  one\n\n  two");
    expect(handleTabFallback(editor, -1)).toBe(true);
    expect(md(editor)).toBe("# Title\n\none\n\ntwo");
  });

  test("quote and callout paragraphs indent and round-trip", () => {
    const quote = fakeEditor("> quoted");
    setCaret(quote, textPos(quote, "quoted"));
    handleTabFallback(quote, 1);
    expect(md(quote)).toBe(">   quoted");
    expect(roundTrip(md(quote))).toBe(">   quoted");

    const callout = fakeEditor("> [!NOTE] T\n> body");
    setCaret(callout, textPos(callout, "body"));
    handleTabFallback(callout, 1);
    expect(md(callout)).toBe("> [!NOTE] T\n>   body");
    expect(roundTrip(md(callout))).toBe("> [!NOTE] T\n>   body");
  });

  test("pre-existing single leading space: Tab reaches 3, Shift-Tab strips 2", () => {
    const editor = fakeEditor(" hello");
    setCaret(editor, textPos(editor, "hello"));
    handleTabFallback(editor, 1);
    expect(md(editor)).toBe("   hello");
    expect(roundTrip(md(editor))).toBe("   hello");
    handleTabFallback(editor, -1);
    expect(md(editor)).toBe(" hello");
  });
});

describe("Tab fallback swallows where indent has no Markdown form", () => {
  test("heading, empty paragraph, image-only paragraph: no change, handled", () => {
    const heading = fakeEditor("## Title");
    setCaret(heading, textPos(heading, "Title"));
    expect(handleTabFallback(heading, 1)).toBe(true);
    expect(handleTabFallback(heading, -1)).toBe(true);
    expect(md(heading)).toBe("## Title");

    const empty = fakeEditor("a\n\n\n\nb");
    const blocks = topLevelBlocks(empty.state.doc);
    const emptyBlock = blocks.find((block) => block.node.content.size === 0);
    if (!emptyBlock) throw new Error("no empty paragraph");
    setCaret(empty, emptyBlock.pos + 1);
    expect(handleTabFallback(empty, 1)).toBe(true);
    expect(md(empty)).toBe("a\n\n\n\nb");

    const image = fakeEditor("![[img.png]]");
    setCaret(image, 1);
    expect(handleTabFallback(image, 1)).toBe(true);
    expect(md(image)).toBe("![[img.png]]");
  });

  test("list item and table cell paragraphs are left to stock sink/jump", () => {
    const list = fakeEditor("- one\n- two");
    setCaret(list, textPos(list, "two"));
    expect(handleTabFallback(list, 1)).toBe(true);
    expect(md(list)).toBe("- one\n- two");

    const table = fakeEditor("| A | B |\n| --- | --- |\n| 1 | 2 |");
    setCaret(table, textPos(table, "1"));
    expect(handleTabFallback(table, 1)).toBe(true);
    expect(handleTabFallback(table, -1)).toBe(true);
    expect(md(table)).toContain("| 1");
    expect(md(table)).not.toContain("  1");
  });

  test("block selection: swallowed, document unchanged", () => {
    const editor = fakeEditor("one\n\ntwo");
    const first = topLevelBlocks(editor.state.doc)[0];
    setBlockRangeSelection(editor, first.pos, first.pos + first.node.nodeSize);
    expect(handleTabFallback(editor, 1)).toBe(true);
    expect(handleTabFallback(editor, -1)).toBe(true);
    expect(md(editor)).toBe("one\n\ntwo");
  });

  test("read-only editor does not swallow Tab", () => {
    const editor = fakeEditor("hello");
    (editor as unknown as { isEditable: boolean }).isEditable = false;
    setCaret(editor, 1);
    expect(handleTabFallback(editor, 1)).toBe(false);
    expect(md(editor)).toBe("hello");
  });
});
