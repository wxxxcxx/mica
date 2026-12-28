// Mobile toolbar panel swap + Aa sub-bar (2026-12-28, AFFiNE
// keyboard-toolbar §2): opening a tool panel hides the keyboard
// and the panel takes its measured height so the toolbar row and
// page do not jump; a non-collapsed markable selection auto-shows
// the Aa format sub-bar, code/math selections get context tools.
// These pin the pure math/mode logic; the live swap (inputMode,
// focus, selection survival) is verified in headless Chromium.
import { describe, expect, test } from "bun:test";
import { MarkdownManager } from "@tiptap/markdown";
import { getSchema } from "@tiptap/core";
import { EditorState, NodeSelection, TextSelection } from "@tiptap/pm/state";
import type { Node as PMNode } from "@tiptap/pm/model";
import { buildExtensions, type TiptapEditorProps } from "../src/components/tiptap/TiptapEditor";
import type { CtxRef } from "../src/components/tiptap/extensions";
import {
  mobileBarMode,
  pointerDownKeepsBlockSelection,
  selectionContextKind,
} from "../src/components/tiptap/menus";
import {
  DEFAULT_PANEL_HEIGHT,
  keyboardHeight,
  panelHeightFor,
  swapPanelTranslateY,
} from "../src/lib/keyboardBar";

describe("keyboardHeight", () => {
  test("closed keyboard measures 0", () => {
    expect(keyboardHeight({ offsetTop: 0, height: 844 }, 844, 844)).toBe(0);
  });

  test("resizes-visual: shrink below baseline is the keyboard", () => {
    expect(keyboardHeight({ offsetTop: 0, height: 524 }, 844, 844)).toBe(320);
  });

  test("resizes-content: layout shrinks too, baseline still measures it", () => {
    // innerHeight already shrunk to 524; only the baseline knows.
    expect(keyboardHeight({ offsetTop: 0, height: 524 }, 844, 524)).toBe(320);
  });

  test("bottom omnibox is not counted as keyboard", () => {
    // Baseline 788 already excludes the 56px omnibox.
    expect(keyboardHeight({ offsetTop: 0, height: 468 }, 788, 844)).toBe(320);
  });

  test("loaded with keyboard open: bottom inset fallback", () => {
    expect(keyboardHeight({ offsetTop: 0, height: 468 }, 468, 844)).toBe(376);
  });

  test("stale baseline taller than the visible band is rejected", () => {
    expect(keyboardHeight({ offsetTop: 0, height: 300 }, 844, 844)).toBe(0);
  });
});

describe("panelHeightFor", () => {
  test("unmeasured keyboard falls back to the AFFiNE default", () => {
    expect(panelHeightFor(0)).toBe(DEFAULT_PANEL_HEIGHT);
    expect(DEFAULT_PANEL_HEIGHT).toBe(330);
  });

  test("measured keyboard height is the panel height", () => {
    expect(panelHeightFor(320)).toBe(320);
    // Short landscape keyboard swaps at its real height.
    expect(panelHeightFor(180)).toBe(180);
  });
});

describe("swapPanelTranslateY", () => {
  const ROW = 57;
  const PANEL = 320;
  const BAR = ROW + PANEL;

  test("row does not move across the swap", () => {
    // Keyboard up: visual bottom 524, row sits at 524-57=467.
    // Panel opens pinned to the no-keyboard bottom (844): the bar
    // (row+panel) bottom lands on 844, row still at 467, panel
    // occupying 524..844 — exactly the keyboard's footprint.
    const y = swapPanelTranslateY({ offsetTop: 0, height: 524 }, BAR, 844, PANEL);
    expect(y).toBe(467);
    expect(y + ROW).toBe(524);
    expect(y + BAR).toBe(844);
  });

  test("row stays pinned while the keyboard animates away", () => {
    for (const height of [524, 620, 760, 844]) {
      expect(swapPanelTranslateY({ offsetTop: 0, height }, BAR, 844, PANEL)).toBe(467);
    }
  });

  test("never observed closed: visual bottom + panel height", () => {
    const y = swapPanelTranslateY({ offsetTop: 0, height: 524 }, BAR, 0, PANEL);
    expect(y + ROW).toBe(524);
  });

  test("bar taller than the screen pins to the top", () => {
    expect(swapPanelTranslateY({ offsetTop: 0, height: 300 }, BAR, 300, PANEL)).toBe(0);
  });
});

// ---------------------------------------------------------- bar mode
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

function stateWith(
  markdown: string,
  selection: (doc: PMNode) => TextSelection | NodeSelection,
) {
  const doc = schema.nodeFromJSON(manager.parse(markdown));
  return EditorState.create({ schema, doc, selection: selection(doc) });
}

function rangeOf(doc: PMNode, text: string): { from: number; to: number } {
  let found: { from: number; to: number } | null = null;
  doc.descendants((node, pos) => {
    if (found) return false;
    if (node.isText && node.text?.includes(text)) {
      const offset = node.text.indexOf(text);
      found = { from: pos + offset, to: pos + offset + text.length };
      return false;
    }
    return true;
  });
  if (!found) throw new Error(`text not found: ${text}`);
  return found;
}

describe("mobileBarMode", () => {
  test("collapsed caret shows the main bar", () => {
    const state = stateWith("hello world", (doc) => {
      const { from } = rangeOf(doc, "hello");
      return TextSelection.create(doc, from);
    });
    expect(mobileBarMode(state, false)).toBe("main");
    expect(selectionContextKind(state)).toBeNull();
  });

  test("non-collapsed markable selection auto-shows Aa", () => {
    const state = stateWith("hello world", (doc) => {
      const { from, to } = rangeOf(doc, "hello");
      return TextSelection.create(doc, from, to);
    });
    expect(mobileBarMode(state, false)).toBe("aa");
    // Inside a table cell a markable selection is still Aa.
    expect(mobileBarMode(state, true)).toBe("aa");
  });

  test("collapsed caret in a table cell shows the table bar", () => {
    const state = stateWith("hello world", (doc) => {
      const { from } = rangeOf(doc, "hello");
      return TextSelection.create(doc, from);
    });
    expect(mobileBarMode(state, true)).toBe("table");
  });

  test("code block selection shows context tools, not Aa", () => {
    const state = stateWith("```\nconst answer = 42;\n```", (doc) => {
      const { from, to } = rangeOf(doc, "answer");
      return TextSelection.create(doc, from, to);
    });
    expect(mobileBarMode(state, false)).toBe("context");
    expect(selectionContextKind(state)).toBe("code");
  });

  test("cross-block selection shows context tools, not Aa", () => {
    const state = stateWith("first para\n\nsecond para", (doc) => {
      const a = rangeOf(doc, "first");
      const b = rangeOf(doc, "second");
      return TextSelection.create(doc, a.from, b.to);
    });
    expect(mobileBarMode(state, false)).toBe("context");
    expect(selectionContextKind(state)).toBe("blocks");
  });

  test("node selection of a code block is code context", () => {
    const state = stateWith("```\ncode here\n```", (doc) => {
      let pos = -1;
      doc.descendants((node, p) => {
        if (node.type.name === "codeBlock") pos = p;
        return pos < 0;
      });
      return NodeSelection.create(doc, pos);
    });
    expect(mobileBarMode(state, false)).toBe("context");
    expect(selectionContextKind(state)).toBe("code");
  });
});

// ------------------------------------- block-selection clear exemption
// P1-3 (2026-12-28 audit, doc-code bug 1): BlockSelectionToolbar's
// document pointerdown capture cleared the block selection for any
// target outside the editor wrap except Radix portals. The mobile
// toolbar (and its panel) renders through BodyPortal outside the
// wrap, so tapping copy/delete/more in the context bar cleared the
// selection before the button's click could act on it.
describe("pointerDownKeepsBlockSelection", () => {
  // Minimal stand-in: closest() matches iff the selector names one of
  // the target's ancestor markers, which pins the exemption selector
  // contents without a DOM.
  const targetIn = (...markers: string[]) => ({
    closest: (selector: string) =>
      markers.some((marker) => selector.includes(marker)) ? {} : null,
  });
  const wrap = { contains: (node: unknown) => node === "inside-wrap" };

  test("mobile toolbar and its panel keep the block selection", () => {
    expect(pointerDownKeepsBlockSelection(targetIn(".mica-mobile-toolbar"), wrap)).toBe(true);
    expect(pointerDownKeepsBlockSelection(targetIn(".mica-mobile-panel"), wrap)).toBe(true);
  });

  test("editor toolbars and Radix portal surfaces keep it", () => {
    expect(pointerDownKeepsBlockSelection(targetIn(".mica-block-selection-toolbar"), wrap)).toBe(true);
    expect(pointerDownKeepsBlockSelection(targetIn(".mica-sel-toolbar"), wrap)).toBe(true);
    expect(pointerDownKeepsBlockSelection(targetIn("[data-radix-popper-content-wrapper]"), wrap)).toBe(true);
    expect(pointerDownKeepsBlockSelection(targetIn("[role='menu']"), wrap)).toBe(true);
    expect(pointerDownKeepsBlockSelection(targetIn("[role='dialog']"), wrap)).toBe(true);
  });

  test("inside the wrap keeps it; elsewhere outside clears it", () => {
    expect(pointerDownKeepsBlockSelection("inside-wrap", wrap)).toBe(true);
    expect(pointerDownKeepsBlockSelection(targetIn(".some-app-chrome"), wrap)).toBe(false);
    expect(pointerDownKeepsBlockSelection(null, wrap)).toBe(false);
    expect(pointerDownKeepsBlockSelection(targetIn(".mica-mobile-toolbar"), null)).toBe(true);
  });
});
