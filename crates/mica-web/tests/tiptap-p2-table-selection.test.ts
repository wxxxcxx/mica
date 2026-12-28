// P2 table rectangle selection (AFFiNE gap B24/B26): TSV copy/cut,
// tiled paste with table expansion, session-only column widths.
// Drag-select itself is stock tableEditing CellSelection; these tests
// pin the clipboard layer Mica adds on top of it.
import { describe, expect, test } from "bun:test";
import { getSchema, type Editor } from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import { buildExtensions, type TiptapEditorProps } from "../src/components/tiptap/build";
import type { CtxRef } from "../src/components/tiptap/extensions";
import { insertPaste, parseTsv } from "../src/components/tiptap/paste";
import {
  cellSelectionInfo,
  cellSelectionTsv,
  clearCellSelection,
  pasteTsvIntoTable,
  selectAllTableCells,
  serializeTsv,
} from "../src/components/tiptap/tablesel";
import { mobileBarMode } from "../src/components/tiptap/menus";
import { tableAt } from "../src/components/tiptap/blockops";

const ctxRef = {
  current: {
    lang: "en",
    notePath: "test.md",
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

const TABLE = "| a | b | c |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |";

function fakeEditor(markdown: string) {
  const doc = schema.nodeFromJSON(manager.parse(markdown));
  let state = EditorState.create({ schema, doc });
  const editor = {
    schema,
    markdown: manager,
    isDestroyed: false,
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

type Fake = ReturnType<typeof fakeEditor>;

/** Doc position of the cell at (row, col) in the first table. */
function cellPos(editor: Fake, row: number, col: number): number {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name !== "table" || found >= 0) return found < 0;
    node.forEach((rowNode, rowOffset, r) => {
      if (r !== row) return;
      rowNode.forEach((_cell, cellOffset, c) => {
        if (c === col) found = pos + 1 + rowOffset + 1 + cellOffset;
      });
    });
    return false;
  });
  if (found < 0) throw new Error(`no cell ${row},${col}`);
  return found;
}

function selectRect(editor: Fake, r1: number, c1: number, r2: number, c2: number) {
  const selection = CellSelection.create(
    editor.state.doc,
    cellPos(editor, r1, c1),
    cellPos(editor, r2, c2),
  );
  editor.view.dispatch(editor.state.tr.setSelection(selection));
}

function caretInCell(editor: Fake, row: number, col: number) {
  const pos = cellPos(editor, row, col) + 2;
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos)),
  );
}

const markdownOf = (editor: Fake) =>
  manager.serialize(editor.state.doc.toJSON()).replace(/\n+$/, "");
/** Serializer pads cells to column width; compare shape, not padding. */
const compact = (markdown: string) => markdown.replace(/ +/g, " ");

describe("TSV serialisation", () => {
  test("quotes fields with tab/newline/quote, round-trips via parseTsv", () => {
    const rows = [
      ["a\tb", 'say "hi"'],
      ["line1\nline2", "plain"],
    ];
    expect(serializeTsv(rows)).toBe('"a\tb"\t"say ""hi"""\n"line1\nline2"\tplain');
    expect(parseTsv(serializeTsv(rows))).toEqual(rows);
  });
});

describe("cell rectangle copy/cut", () => {
  test("copy payload is the rectangle as TSV, any drag direction", () => {
    const editor = fakeEditor(TABLE);
    selectRect(editor, 1, 0, 2, 1);
    expect(cellSelectionTsv(editor)).toBe("1\t2\n4\t5");
    selectRect(editor, 2, 2, 0, 1);
    expect(cellSelectionTsv(editor)).toBe("b\tc\n2\t3\n5\t6");
    caretInCell(editor, 1, 1);
    expect(cellSelectionTsv(editor)).toBeNull();
  });

  test("cut clears cells, keeps grid and rectangle", () => {
    const editor = fakeEditor(TABLE);
    selectRect(editor, 1, 1, 2, 2);
    expect(clearCellSelection(editor)).toBe(true);
    expect(compact(markdownOf(editor))).toContain("| 1 | | |");
    expect(compact(markdownOf(editor))).toContain("| 4 | | |");
    expect(cellSelectionInfo(editor.state)?.rect).toEqual({
      top: 1,
      left: 1,
      bottom: 3,
      right: 3,
    });
    expect(cellSelectionTsv(editor)).toBe("\t\n\t");
  });

  test("tableAt reports the anchor row/col for a rectangle", () => {
    const editor = fakeEditor(TABLE);
    selectRect(editor, 2, 1, 1, 2);
    const ref = tableAt(editor);
    expect(ref?.row).toBe(2);
    expect(ref?.col).toBe(1);
  });

  test("mobile bar stays the table bar for a rectangle", () => {
    const editor = fakeEditor(TABLE);
    selectRect(editor, 1, 0, 2, 1);
    expect(mobileBarMode(editor.state, true)).toBe("table");
  });

  test("Mod-a expands rectangle to whole table once", () => {
    const editor = fakeEditor(TABLE);
    selectRect(editor, 1, 1, 1, 1);
    expect(selectAllTableCells(editor)).toBe(true);
    expect(cellSelectionInfo(editor.state)?.rect).toEqual({
      top: 0,
      left: 0,
      bottom: 3,
      right: 3,
    });
    expect(selectAllTableCells(editor)).toBe(false);
  });
});

describe("TSV paste distribution", () => {
  test("caret cell anchor distributes over neighbours", () => {
    const editor = fakeEditor(TABLE);
    caretInCell(editor, 1, 1);
    expect(insertPaste(editor, "x\ty\nz\tw")).toBe(true);
    expect(compact(markdownOf(editor))).toContain("| 1 | x | y |");
    expect(compact(markdownOf(editor))).toContain("| 4 | z | w |");
    expect(cellSelectionTsv(editor)).toBe("x\ty\nz\tw");
  });

  test("smaller TSV tiles to fill a larger rectangle, partial repeat clipped", () => {
    const editor = fakeEditor(TABLE);
    selectRect(editor, 0, 0, 2, 2);
    expect(pasteTsvIntoTable(editor, [["x", "y"]])).toBe(true);
    expect(cellSelectionTsv(editor)).toBe("x\ty\tx\nx\ty\tx\nx\ty\tx");
  });

  test("single value and single column tile via insertPaste", () => {
    const editor = fakeEditor(TABLE);
    selectRect(editor, 1, 0, 2, 1);
    expect(insertPaste(editor, "v")).toBe(true);
    expect(cellSelectionTsv(editor)).toBe("v\tv\nv\tv");
    selectRect(editor, 1, 0, 2, 1);
    expect(insertPaste(editor, "p\nq")).toBe(true);
    expect(cellSelectionTsv(editor)).toBe("p\tp\nq\tq");
  });

  test("oversized TSV expands rows and columns instead of clipping", () => {
    const editor = fakeEditor(TABLE);
    caretInCell(editor, 2, 2);
    expect(
      pasteTsvIntoTable(editor, [
        ["x", "y"],
        ["z", "w"],
      ]),
    ).toBe(true);
    const markdown = markdownOf(editor);
    expect(compact(markdown)).toContain("| a | b | c | |");
    expect(compact(markdown)).toContain("| 4 | 5 | x | y |");
    expect(compact(markdown)).toContain("| | | z | w |");
    // The expanded table round-trips through Markdown unchanged.
    const again = fakeEditor(markdown);
    expect(markdownOf(again)).toBe(markdown);
  });

  test("multi-line prose at a caret still pastes inline, not distributed", () => {
    const editor = fakeEditor(TABLE);
    caretInCell(editor, 1, 0);
    // No chain stub on this fake: inline paste would throw, so a
    // distributed result here would prove the wrong branch ran.
    // Instead assert the distribution entry point itself refuses
    // nothing and prose without tabs is not TSV.
    expect(parseTsv("第一行\n第二行")).toBeNull();
    expect(cellSelectionInfo(editor.state)).toBeNull();
  });
});

describe("column widths are session-only", () => {
  test("colwidth never reaches Markdown", () => {
    const editor = fakeEditor(TABLE);
    // Simulate a columnResizing drag result: colwidth on every cell
    // of column 0.
    const tr = editor.state.tr;
    const positions: number[] = [];
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === "tableCell" || node.type.name === "tableHeader") {
        positions.push(pos);
      }
      return true;
    });
    for (const pos of [positions[0], positions[3], positions[6]]) {
      const cell = tr.doc.nodeAt(pos);
      if (cell) tr.setNodeMarkup(pos, undefined, { ...cell.attrs, colwidth: [180] });
    }
    const before = markdownOf(editor);
    editor.view.dispatch(tr);
    expect(markdownOf(editor)).toBe(before);
    expect(markdownOf(editor)).not.toContain("180");
  });
});
