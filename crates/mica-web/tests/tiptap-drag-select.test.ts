// Marquee block selection (dragselect.ts): the pure gesture machine
// and geometry behind dragging from blank surface (gutters, gaps,
// below the last block) to select top-level blocks, plus the
// backwards-anchor range an upward marquee produces and its
// interplay with the existing Shift+Arrow / Delete block ops.
// DOM wiring (pointer capture, rectangle paint, click suppression)
// is covered by the headless desktop check, not here.
import { describe, expect, test } from "bun:test";
import { MarkdownManager } from "@tiptap/markdown";
import { getSchema, type Editor } from "@tiptap/core";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { history } from "@tiptap/pm/history";
import { isNodeRangeSelection } from "@tiptap/extension-node-range";
import { buildExtensions, type TiptapEditorProps } from "../src/components/tiptap/TiptapEditor";
import type { CtxRef } from "../src/components/tiptap/extensions";
import {
  MARQUEE_IDLE,
  MARQUEE_START_PX,
  intersectedBlockRange,
  isBlankPoint,
  marqueeRect,
  marqueeTransition,
  type MarqueeRect,
  type MarqueeState,
} from "../src/components/tiptap/dragselect";
import {
  deleteSelectedBlocks,
  selectedBlocks,
  setBlockRangeSelection,
  shiftBlockRangeSelection,
} from "../src/components/tiptap/selection";
import { topLevelBlocks } from "../src/components/tiptap/missing";

describe("marquee state machine", () => {
  const down = (state: MarqueeState, x = 100, y = 100) =>
    marqueeTransition(state, { type: "down", pointerId: 1, x, y });
  const move = (state: MarqueeState, x: number, y: number, pointerId = 1) =>
    marqueeTransition(state, { type: "move", pointerId, x, y });

  test("press arms, travel past the threshold activates, release commits", () => {
    const armed = down(MARQUEE_IDLE);
    expect(armed.state.phase).toBe("armed");
    expect(armed.effect).toBe("none");

    // Jitter under the threshold stays a potential click.
    const jitter = move(armed.state, 100 + MARQUEE_START_PX, 100);
    expect(jitter.state.phase).toBe("armed");
    expect(jitter.effect).toBe("none");

    const active = move(jitter.state, 160, 220);
    expect(active.state.phase).toBe("active");
    expect(active.effect).toBe("activate");
    if (active.state.phase === "active") {
      expect(active.state.start).toEqual({ x: 100, y: 100 });
      expect(active.state.current).toEqual({ x: 160, y: 220 });
    }

    const updated = move(active.state, 160, 260);
    expect(updated.effect).toBe("update");

    const done = marqueeTransition(updated.state, { type: "up", pointerId: 1 });
    expect(done.state.phase).toBe("idle");
    expect(done.effect).toBe("commit");
  });

  test("release before the threshold is a plain click", () => {
    const armed = down(MARQUEE_IDLE).state;
    const done = marqueeTransition(armed, { type: "up", pointerId: 1 });
    expect(done.state.phase).toBe("idle");
    expect(done.effect).toBe("click");
  });

  test("Escape cancels an active marquee but only disarms an armed press", () => {
    const armed = down(MARQUEE_IDLE).state;
    expect(marqueeTransition(armed, { type: "escape" }).effect).toBe("none");

    const active = move(armed, 200, 200).state;
    const cancelled = marqueeTransition(active, { type: "escape" });
    expect(cancelled.state.phase).toBe("idle");
    expect(cancelled.effect).toBe("cancel");
  });

  test("pointercancel and a second pointer cancel an active marquee", () => {
    const armed = down(MARQUEE_IDLE).state;
    const active = move(armed, 200, 200).state;
    expect(marqueeTransition(active, { type: "cancel", pointerId: 1 }).effect).toBe("cancel");
    expect(
      marqueeTransition(active, { type: "down", pointerId: 2, x: 0, y: 0 }).effect,
    ).toBe("cancel");
    // The second pointer merely disarms a press that never activated.
    expect(
      marqueeTransition(armed, { type: "down", pointerId: 2, x: 0, y: 0 }).effect,
    ).toBe("none");
  });

  test("events from another pointer are ignored", () => {
    const armed = down(MARQUEE_IDLE).state;
    expect(move(armed, 300, 300, 2).state.phase).toBe("armed");
    expect(marqueeTransition(armed, { type: "up", pointerId: 2 }).state.phase).toBe("armed");
    const active = move(armed, 200, 200).state;
    expect(marqueeTransition(active, { type: "up", pointerId: 2 }).state.phase).toBe("active");
  });
});

describe("marquee geometry", () => {
  // Column x 200..800; three blocks stacked with gaps, then blank tail.
  const region: MarqueeRect = { left: 0, top: 50, right: 1000, bottom: 900 };
  const blocks: (MarqueeRect | null)[] = [
    { left: 200, top: 100, right: 800, bottom: 140 },
    { left: 200, top: 150, right: 800, bottom: 190 },
    { left: 200, top: 200, right: 800, bottom: 240 },
  ];

  test("gutters, gaps and the blank tail are blank starts; blocks are not", () => {
    expect(isBlankPoint({ x: 100, y: 120 }, region, blocks)).toBe(true); // left gutter
    expect(isBlankPoint({ x: 900, y: 120 }, region, blocks)).toBe(true); // right gutter
    expect(isBlankPoint({ x: 500, y: 145 }, region, blocks)).toBe(true); // gap
    expect(isBlankPoint({ x: 500, y: 600 }, region, blocks)).toBe(true); // below last
    expect(isBlankPoint({ x: 500, y: 120 }, region, blocks)).toBe(false); // on a block
    expect(isBlankPoint({ x: 200, y: 120 }, region, blocks)).toBe(false); // block edge
    expect(isBlankPoint({ x: 500, y: 20 }, region, blocks)).toBe(false); // above wrap
    expect(isBlankPoint({ x: 1200, y: 120 }, region, blocks)).toBe(false); // outside region
  });

  test("fold-hidden (null) blocks never claim a point", () => {
    const withHidden: (MarqueeRect | null)[] = [blocks[0], null, blocks[2]];
    expect(isBlankPoint({ x: 500, y: 170 }, region, withHidden)).toBe(true);
  });

  test("rectangle normalises for drags in any direction", () => {
    expect(marqueeRect({ x: 900, y: 600 }, { x: 300, y: 120 })).toEqual({
      left: 300,
      top: 120,
      right: 900,
      bottom: 600,
    });
  });

  test("intersected range is the contiguous span the rectangle passes over", () => {
    // From the left gutter across the first two blocks.
    expect(
      intersectedBlockRange(blocks, marqueeRect({ x: 100, y: 90 }, { x: 500, y: 170 })),
    ).toEqual({ first: 0, last: 1 });
    // From below the last block up over the last two.
    expect(
      intersectedBlockRange(blocks, marqueeRect({ x: 500, y: 600 }, { x: 500, y: 160 })),
    ).toEqual({ first: 1, last: 2 });
    // Purely inside the gutter: nothing selected.
    expect(
      intersectedBlockRange(blocks, marqueeRect({ x: 60, y: 90 }, { x: 120, y: 300 })),
    ).toBeNull();
    // Merely touching a block edge does not select it.
    expect(
      intersectedBlockRange(blocks, marqueeRect({ x: 100, y: 90 }, { x: 200, y: 170 })),
    ).toBeNull();
    expect(
      intersectedBlockRange(blocks, marqueeRect({ x: 500, y: 600 }, { x: 500, y: 240 })),
    ).toBeNull();
  });

  test("a hidden block inside the span does not break the range", () => {
    const withHidden: (MarqueeRect | null)[] = [blocks[0], null, blocks[2]];
    expect(
      intersectedBlockRange(withHidden, marqueeRect({ x: 100, y: 90 }, { x: 500, y: 300 })),
    ).toEqual({ first: 0, last: 2 });
  });
});

// --- Backwards range (upward marquee) against a real doc ---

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
  const view = {
    blurred: false,
    dispatch(tr: Transaction) {
      state = state.apply(tr);
    },
    focus() {
      view.blurred = false;
    },
    dom: {
      blur() {
        view.blurred = true;
      },
    },
  };
  const editor = {
    schema,
    markdown: manager,
    get state() {
      return state;
    },
    view,
  };
  return editor as unknown as Editor & { state: EditorState; view: typeof view };
}

const md = (editor: Editor) =>
  manager.serialize(editor.state.doc.toJSON()).replace(/\n+$/, "");
const selectedTexts = (editor: Editor) =>
  selectedBlocks(editor).map((block) => block.node.textContent);

describe("upward marquee range", () => {
  test("backwards range selects the same blocks, anchored at the end", () => {
    const editor = fakeEditor("alpha\n\nbeta\n\ngamma\n\ndelta");
    const blocks = topLevelBlocks(editor.state.doc);
    setBlockRangeSelection(editor, blocks[1].pos, blocks[2].pos + blocks[2].node.nodeSize, {
      backwards: true,
    });
    expect(isNodeRangeSelection(editor.state.selection)).toBe(true);
    expect(editor.state.selection.isBackwards).toBe(true);
    expect(selectedTexts(editor)).toEqual(["beta", "gamma"]);
  });

  test("Shift+Arrow extends an upward range upward and shrinks it back", () => {
    const editor = fakeEditor("alpha\n\nbeta\n\ngamma\n\ndelta");
    const blocks = topLevelBlocks(editor.state.doc);
    setBlockRangeSelection(editor, blocks[2].pos, blocks[3].pos + blocks[3].node.nodeSize, {
      backwards: true,
    });
    shiftBlockRangeSelection(editor, -1);
    expect(selectedTexts(editor)).toEqual(["beta", "gamma", "delta"]);
    shiftBlockRangeSelection(editor, 1);
    expect(selectedTexts(editor)).toEqual(["gamma", "delta"]);
  });

  test("Delete removes a backwards range like any block selection", () => {
    const editor = fakeEditor("alpha\n\nbeta\n\ngamma");
    const blocks = topLevelBlocks(editor.state.doc);
    setBlockRangeSelection(editor, blocks[0].pos, blocks[1].pos + blocks[1].node.nodeSize, {
      backwards: true,
    });
    expect(deleteSelectedBlocks(editor)).toBe(true);
    expect(md(editor)).toBe("gamma");
  });

  test("forward range stays the default", () => {
    const editor = fakeEditor("alpha\n\nbeta");
    const blocks = topLevelBlocks(editor.state.doc);
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1)),
    );
    setBlockRangeSelection(editor, blocks[0].pos, blocks[1].pos + blocks[1].node.nodeSize);
    expect(editor.state.selection.isForwards).toBe(true);
    expect(selectedTexts(editor)).toEqual(["alpha", "beta"]);
  });
});
