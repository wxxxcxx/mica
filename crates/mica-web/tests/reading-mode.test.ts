// Page-level reading/editing toggle: mode resolution, caret restore
// clamping, reading-mode link actions, and the transaction guard
// that keeps programmatic edits (task checkbox, keymap commands)
// out of a reading page.
import { describe, expect, test } from "bun:test";
import { EditorState } from "@tiptap/pm/state";
import { getSchema } from "@tiptap/core";
import {
  canToggleReading,
  clampSelection,
  readingLinkAction,
  resolvePageMode,
} from "../src/lib/readingMode";
import {
  EXTERNAL_RELOAD_META,
  makeReadOnlyGuard,
  type CtxRef,
} from "../src/components/tiptap/extensions";
import { buildExtensions, type TiptapEditorProps } from "../src/components/tiptap/build";

describe("resolvePageMode", () => {
  test("blocks by default, reading when toggled", () => {
    expect(resolvePageMode({ reading: false, source: false })).toBe("blocks");
    expect(resolvePageMode({ reading: true, source: false })).toBe("reading");
  });

  test("source wins over reading (mutually exclusive)", () => {
    expect(resolvePageMode({ reading: true, source: true })).toBe("source");
    expect(resolvePageMode({ reading: false, source: true })).toBe("source");
  });

  test("toggle unavailable only in source", () => {
    expect(canToggleReading("blocks")).toBe(true);
    expect(canToggleReading("reading")).toBe(true);
    expect(canToggleReading("source")).toBe(false);
  });
});

describe("clampSelection", () => {
  test("restores the saved caret verbatim inside the doc", () => {
    expect(clampSelection({ from: 5, to: 9 }, 100)).toEqual({ from: 5, to: 9 });
  });

  test("clamps past an externally shrunk doc", () => {
    expect(clampSelection({ from: 50, to: 80 }, 20)).toEqual({ from: 20, to: 20 });
    expect(clampSelection({ from: 10, to: 80 }, 20)).toEqual({ from: 10, to: 20 });
  });

  test("nothing to restore", () => {
    expect(clampSelection(null, 100)).toBeNull();
    expect(clampSelection({ from: 1, to: 1 }, 0)).toBeNull();
  });
});

describe("readingLinkAction", () => {
  test("web, mail and phone links open externally", () => {
    expect(readingLinkAction("https://example.com/x")).toEqual({
      kind: "external",
      href: "https://example.com/x",
    });
    expect(readingLinkAction("mailto:a@b.c").kind).toBe("external");
    expect(readingLinkAction("//example.com").kind).toBe("external");
  });

  test("relative .md links open the note", () => {
    expect(readingLinkAction("other.md")).toEqual({ kind: "note", target: "other.md" });
    expect(readingLinkAction("./folder/Note.md#heading")).toEqual({
      kind: "note",
      target: "folder/Note.md",
    });
    expect(readingLinkAction("%E7%AC%94%E8%AE%B0.md")).toEqual({
      kind: "note",
      target: "笔记.md",
    });
  });

  test("fragments, unsafe schemes and non-note relatives stay inert", () => {
    expect(readingLinkAction("#section").kind).toBe("none");
    expect(readingLinkAction("javascript:alert(1)").kind).toBe("none");
    expect(readingLinkAction("data:text/html,x").kind).toBe("none");
    expect(readingLinkAction("attachments/pic.png").kind).toBe("none");
    expect(readingLinkAction("").kind).toBe("none");
  });
});

describe("read-only transaction guard", () => {
  const ctxRef = {
    current: {
      lang: "en",
      readOnly: true,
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
  const doc = schema.node("doc", null, [
    schema.node("paragraph", null, [schema.text("hello")]),
  ]);
  const guard = makeReadOnlyGuard(ctxRef);
  const plugins = guard.config.addProseMirrorPlugins?.call({} as never) ?? [];
  const filter = plugins[0]?.spec.filterTransaction;
  if (!filter) throw new Error("guard plugin has no filterTransaction");
  const state = EditorState.create({ schema, doc });

  test("document edits are filtered while reading", () => {
    const insert = state.tr.insertText("x", 2);
    expect(filter(insert, state)).toBe(false);
    const attr = state.tr.setNodeMarkup(0, undefined, {});
    expect(attr.docChanged).toBe(true);
    expect(filter(attr, state)).toBe(false);
  });

  test("selection/meta transactions pass", () => {
    const metaOnly = state.tr.setMeta("preventUpdate", true);
    expect(filter(metaOnly, state)).toBe(true);
  });

  test("external reload replacement passes", () => {
    const reload = state.tr
      .replaceWith(0, doc.content.size, schema.node("paragraph", null, [schema.text("new")]))
      .setMeta(EXTERNAL_RELOAD_META, true);
    expect(filter(reload, state)).toBe(true);
  });

  test("everything passes while editing", () => {
    (ctxRef.current as { readOnly: boolean }).readOnly = false;
    expect(filter(state.tr.insertText("x", 2), state)).toBe(true);
    (ctxRef.current as { readOnly: boolean }).readOnly = true;
  });
});
