// Long-press drag (mobile): pure gesture machine in
// src/components/tiptap/longpress.ts, plus the drop transaction it
// commits through (moveBlockToBoundary) — Markdown order and undo.
import { describe, expect, test } from "bun:test";
import { MarkdownManager } from "@tiptap/markdown";
import { getSchema, type Editor } from "@tiptap/core";
import { EditorState, type Transaction } from "@tiptap/pm/state";
import { history, undo } from "@tiptap/pm/history";
import { buildExtensions, type TiptapEditorProps } from "../src/components/tiptap/TiptapEditor";
import type { CtxRef } from "../src/components/tiptap/extensions";
import { moveBlockToBoundary } from "../src/components/tiptap/blockops";
import { topLevelBlocks } from "../src/components/tiptap/missing";
import {
  IDLE,
  LONG_PRESS_MS,
  longPressTransition,
  type LongPressEvent,
  type LongPressState,
} from "../src/components/tiptap/longpress";

const down = (x = 100, y = 100, pointerId = 1, now = 0): LongPressEvent => ({
  type: "down",
  pointerId,
  x,
  y,
  now,
});
const move = (x: number, y: number, pointerId = 1): LongPressEvent => ({
  type: "move",
  pointerId,
  x,
  y,
});
const up = (pointerId = 1): LongPressEvent => ({ type: "up", pointerId });
const timer = (now: number): LongPressEvent => ({ type: "timer", now });

function run(events: LongPressEvent[]): { state: LongPressState; effects: string[] } {
  let state: LongPressState = IDLE;
  const effects: string[] = [];
  for (const event of events) {
    const next = longPressTransition(state, event);
    state = next.state;
    effects.push(next.effect);
  }
  return { state, effects };
}

const lift = [down(), timer(LONG_PRESS_MS)];

describe("long-press gesture machine", () => {
  test("quick tap reports nothing (caret / double-tap select stay native)", () => {
    const { state, effects } = run([down(), move(103, 102), up()]);
    expect(effects).toEqual(["none", "none", "none"]);
    expect(state.phase).toBe("idle");
  });

  test("moving past the threshold before the hold cancels into scroll", () => {
    const { state, effects } = run([down(), move(100, 111), timer(LONG_PRESS_MS + 500), up()]);
    expect(effects).toEqual(["none", "cancel", "none", "none"]);
    expect(state.phase).toBe("idle");
  });

  test("small jitter within the threshold still lifts at 350ms", () => {
    const { state, effects } = run([down(), move(106, 107), timer(LONG_PRESS_MS - 1), timer(LONG_PRESS_MS)]);
    expect(effects).toEqual(["none", "none", "none", "lift"]);
    expect(state.phase).toBe("lifted");
  });

  test("stationary release after lift opens the block menu, no drop", () => {
    const { effects } = run([...lift, move(104, 105), up()]);
    expect(effects).toEqual(["none", "lift", "none", "menu"]);
  });

  test("dragging after lift drops on release", () => {
    const { state, effects } = run([...lift, move(100, 160), move(100, 220), up()]);
    expect(effects).toEqual(["none", "lift", "drag", "drag", "drop"]);
    expect(state.phase).toBe("idle");
  });

  test("dragging back to the origin still drops (boundary no-op downstream)", () => {
    const { effects } = run([...lift, move(100, 200), move(100, 101), up()]);
    expect(effects.at(-1)).toBe("drop");
  });

  test("Escape cancels a lifted drag without dropping", () => {
    const { state, effects } = run([...lift, move(100, 200), { type: "escape" }, up()]);
    expect(effects).toEqual(["none", "lift", "drag", "cancel", "none"]);
    expect(state.phase).toBe("idle");
  });

  test("Escape cancels a pending press: the hold timer never lifts", () => {
    const { state, effects } = run([down(), { type: "escape" }, timer(LONG_PRESS_MS + 500), up()]);
    expect(effects).toEqual(["none", "none", "none", "none"]);
    expect(state.phase).toBe("idle");
  });

  test("pointercancel cancels; a second finger cancels pending and lifted", () => {
    expect(run([...lift, { type: "cancel", pointerId: 1 }]).effects.at(-1)).toBe("cancel");
    expect(run([down(), down(200, 200, 2)]).effects.at(-1)).toBe("cancel");
    expect(run([...lift, down(200, 200, 2)]).effects.at(-1)).toBe("cancel");
  });

  test("events from other pointers do not disturb the gesture", () => {
    const { effects } = run([down(), move(100, 300, 2), up(2), timer(LONG_PRESS_MS), up()]);
    expect(effects).toEqual(["none", "none", "none", "lift", "menu"]);
  });
});

// Drop transaction: same fake-editor harness as tiptap-mobile-touch.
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

const markdownOf = (editor: Editor) =>
  manager.serialize(editor.state.doc.toJSON()).replace(/\n+$/, "");

describe("long-press drop transaction", () => {
  test("reorder serialises to Markdown in the new order, one undo restores", () => {
    const editor = fakeEditor("alpha\n\nbravo\n\ncharlie");
    const blocks = topLevelBlocks(editor.state.doc);
    const last = blocks[2];
    expect(moveBlockToBoundary(editor, blocks[0], last.pos + last.node.nodeSize)).toBe(true);
    expect(markdownOf(editor)).toBe("bravo\n\ncharlie\n\nalpha");
    let state = editor.state;
    undo(state, (tr) => {
      state = state.apply(tr);
    });
    expect(manager.serialize(state.doc.toJSON()).replace(/\n+$/, "")).toBe(
      "alpha\n\nbravo\n\ncharlie",
    );
  });
});
