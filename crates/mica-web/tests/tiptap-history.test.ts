// Undo-history semantics the editor relies on:
// 1. Empty-block deletion must be its own undo event. The delete
//    transaction always entered history, but prosemirror-history
//    groups changes within 500ms, so Enter (create empty block) +
//    Backspace (delete it) formed one group and Ctrl+Z reverted both
//    — looking like the deletion could not be undone. keymap.ts /
//    blockops.ts / selection.ts therefore closeHistory() around
//    block deletions; this pins the grouping behaviour that fix
//    depends on.
// 2. External reload (conflict load-latest) replaces the doc with
//    addToHistory:false and rebuilds EditorState, dropping the
//    undo/redo stacks so Ctrl+Z cannot resurrect the old document.
import { describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { closeHistory, history, redo, undo, undoDepth } from "@tiptap/pm/history";
import { joinBackward, splitBlock } from "@tiptap/pm/commands";
import { buildExtensions, type TiptapEditorProps } from "../src/components/tiptap/build";
import type { CtxRef } from "../src/components/tiptap/extensions";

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
  prefs: { spellcheck: false, wikiComplete: true, mdShortcuts: true },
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

const schema = getSchema(buildExtensions(props, ctxRef));
const paragraph = (text?: string) =>
  schema.nodes.paragraph.create(null, text ? schema.text(text) : undefined);
const docOf = (...blocks: ReturnType<typeof paragraph>[]) =>
  schema.nodes.doc.create(null, blocks);

function stateWith(doc: ReturnType<typeof docOf>, caret: number) {
  const state = EditorState.create({ schema, doc, plugins: [history()] });
  return state.apply(state.tr.setSelection(TextSelection.create(state.doc, caret)));
}

describe("empty-block deletion undo grouping", () => {
  test("Enter + Backspace in quick succession groups into one event (the bug)", () => {
    let state = stateWith(docOf(paragraph("hello")), 6);
    splitBlock(state, (tr) => { state = state.apply(tr); });
    expect(state.doc.toString()).toBe('doc(paragraph("hello"), paragraph)');
    joinBackward(state, (tr) => { state = state.apply(tr); });
    expect(state.doc.toString()).toBe('doc(paragraph("hello"))');
    // One undo reverts create+delete together: net zero, the empty
    // block never comes back.
    undo(state, (tr) => { state = state.apply(tr); });
    expect(state.doc.toString()).toBe('doc(paragraph("hello"))');
  });

  test("closeHistory deletion is its own event and undoes alone (the fix)", () => {
    let state = stateWith(docOf(paragraph("hello")), 6);
    splitBlock(state, (tr) => { state = state.apply(tr); });
    // Mirror keymap.deleteEmptyParagraph: delete + closeHistory, then
    // an empty closeHistory transaction.
    const pos = 7;
    const tr = state.tr.delete(pos, pos + 2);
    tr.setSelection(TextSelection.near(tr.doc.resolve(pos - 1), -1));
    closeHistory(tr);
    state = state.apply(tr);
    state = state.apply(closeHistory(state.tr));
    expect(state.doc.toString()).toBe('doc(paragraph("hello"))');
    // Ctrl+Z restores just the empty block...
    undo(state, (t) => { state = state.apply(t); });
    expect(state.doc.toString()).toBe('doc(paragraph("hello"), paragraph)');
    // ...and a second Ctrl+Z undoes the Enter that created it.
    undo(state, (t) => { state = state.apply(t); });
    expect(state.doc.toString()).toBe('doc(paragraph("hello"))');
    // Redo walks back through both events separately.
    redo(state, (t) => { state = state.apply(t); });
    expect(state.doc.toString()).toBe('doc(paragraph("hello"), paragraph)');
    redo(state, (t) => { state = state.apply(t); });
    expect(state.doc.toString()).toBe('doc(paragraph("hello"))');
  });
});

describe("external reload history clearing", () => {
  test("addToHistory:false replace + state rebuild drops undo stack", () => {
    let state = stateWith(docOf(paragraph("mine")), 5);
    state = state.apply(state.tr.insertText(" edited"));
    expect(undoDepth(state)).toBeGreaterThan(0);
    // Mirror TiptapEditor's external-sync effect.
    const external = docOf(paragraph("external version"));
    const tr = state.tr.replaceWith(0, state.doc.content.size, external.content);
    tr.setMeta("addToHistory", false);
    state = state.apply(tr);
    state = EditorState.create({
      schema: state.schema,
      doc: state.doc,
      plugins: state.plugins,
      selection: TextSelection.near(state.doc.resolve(1)),
    });
    expect(state.doc.toString()).toBe('doc(paragraph("external version"))');
    expect(undoDepth(state)).toBe(0);
    // Ctrl+Z is a no-op: the pre-reload document cannot come back.
    const undone = undo(state, (t) => { state = state.apply(t); });
    expect(undone).toBe(false);
    expect(state.doc.toString()).toBe('doc(paragraph("external version"))');
  });
});
