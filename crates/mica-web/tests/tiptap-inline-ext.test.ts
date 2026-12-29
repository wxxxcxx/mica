// Slim element extension points: one click matrix executor for
// wikilink / #tag / external link, a one-line-per-element
// registry of generic ElementDefinitions, and the data-driven
// edit transactions behind each element's editor popover
// (note picker + display name, tag rename, link URL + text).
import { describe, expect, test } from "bun:test";
import { getSchema, type JSONContent } from "@tiptap/core";
import { EditorState, NodeSelection, TextSelection } from "@tiptap/pm/state";
import { buildExtensions } from "../src/components/tiptap/build";
import { fakeHost, fakeHostRef } from "./fakeHost";
import {
  decideElementClick,
  executeElementClick,
} from "../src/components/tiptap/elements/click";
import {
  ELEMENTS,
  elementAtSelection,
  elementForType,
} from "../src/components/tiptap/elements";
import {
  notePickerItems,
  wikiLinkAttrsAt,
  wikiLinkEditTransaction,
} from "../src/components/tiptap/elements/wiki-link/model";
import {
  normalizeTagInput,
  tagAtRange,
  tagEditTransaction,
  tagPickerItems,
} from "../src/components/tiptap/elements/tag/model";
import {
  linkEditAt,
  linkEditTransaction,
  linkRemoveTransaction,
} from "../src/components/tiptap/elements/link/model";

const editing = { readOnly: false, touch: false, wasSelected: false };
const reading = { readOnly: true, touch: false, wasSelected: false };
const touchFirst = { readOnly: false, touch: true, wasSelected: false };
const touchSecond = { readOnly: false, touch: true, wasSelected: true };

describe("decideElementClick: edit-first", () => {
  test("desktop plain click edits, Mod/middle click activates", () => {
    expect(decideElementClick("edit-first", { button: 0, detail: 1 }, editing)).toBe("edit");
    expect(decideElementClick("edit-first", { button: 0, detail: 1, metaKey: true }, editing)).toBe("activate");
    expect(decideElementClick("edit-first", { button: 0, detail: 1, ctrlKey: true }, editing)).toBe("activate");
    expect(decideElementClick("edit-first", { button: 1 }, editing)).toBe("activate");
  });
  test("reading plain click/tap activates", () => {
    expect(decideElementClick("edit-first", { button: 0, detail: 1 }, reading)).toBe("activate");
    expect(
      decideElementClick("edit-first", { button: 0, detail: 1 }, { ...reading, touch: true }),
    ).toBe("activate");
  });
  test("touch editing is two-stage: select, then edit", () => {
    expect(decideElementClick("edit-first", { button: 0, detail: 1 }, touchFirst)).toBe("select");
    expect(decideElementClick("edit-first", { button: 0, detail: 1 }, touchSecond)).toBe("edit");
  });
  test("shift/alt, right click, drag-selection and keyboard", () => {
    expect(decideElementClick("edit-first", { button: 0, shiftKey: true }, editing)).toBe("selection");
    expect(decideElementClick("edit-first", { button: 0, altKey: true, metaKey: true }, reading)).toBe("selection");
    expect(decideElementClick("edit-first", { button: 2, detail: 1 }, reading)).toBe("none");
    expect(
      decideElementClick("edit-first", { button: 0, detail: 1 }, { ...editing, selectionGesture: true }),
    ).toBe("selection");
    expect(decideElementClick("edit-first", { button: 0, detail: 0 }, editing)).toBe("activate");
  });
});

describe("decideElementClick: two-stage / activate / none", () => {
  test("two-stage selects first, edits second, reading activates", () => {
    expect(decideElementClick("two-stage", { button: 0, detail: 1 }, editing)).toBe("select");
    expect(
      decideElementClick("two-stage", { button: 0, detail: 1 }, { ...editing, wasSelected: true }),
    ).toBe("edit");
    expect(decideElementClick("two-stage", { button: 0, detail: 1 }, reading)).toBe("activate");
  });
  test("activate acts in both modes; none never does", () => {
    expect(decideElementClick("activate", { button: 0, detail: 1 }, editing)).toBe("activate");
    expect(decideElementClick("activate", { button: 0, detail: 1 }, touchFirst)).toBe("activate");
    expect(decideElementClick("activate", { button: 0, shiftKey: true }, editing)).toBe("selection");
    expect(decideElementClick("none", { button: 0, detail: 1 }, reading)).toBe("none");
  });
  test("executeElementClick runs only the decided handler", () => {
    const calls: string[] = [];
    const handlers = {
      edit: () => calls.push("edit"),
      activate: () => calls.push("activate"),
      select: () => calls.push("select"),
    };
    expect(executeElementClick("edit-first", { button: 0, detail: 1 }, touchFirst, handlers)).toBe("select");
    expect(executeElementClick("edit-first", { button: 0, detail: 1 }, editing, handlers)).toBe("edit");
    expect(calls).toEqual(["select", "edit"]);
  });
});

describe("element registry", () => {
  test("wikiLink/tag/link register one line each, edit-first + editor", () => {
    const elements = ["wikiLink", "tag", "link"].map((type) =>
      elementForType(type),
    );
    expect(elements.map((element) => element?.type)).toEqual([
      "wikiLink",
      "tag",
      "link",
    ]);
    // One registration per element in the unified registry.
    const types = ELEMENTS.map((element) => element.type);
    expect(new Set(types).size).toBe(types.length);
    for (const element of elements) {
      if (!element) throw new Error("missing inline element");
      expect(element.click).toBe("edit-first");
      expect(typeof element.editor).toBe("function");
      expect(typeof element.actions).toBe("function");
      expect(typeof element.at).toBe("function");
      expect(element.label.zh).not.toBe("");
      expect(element.label.en).not.toBe("");
      // Inline elements never fill the block turn-into slot;
      // wikiLink/tag contribute slash entries, link does not.
      expect(element.turnInto).toBeUndefined();
      expect(element.icon).toBeDefined();
    }
    expect(elementForType("wikiLink")?.slash?.map((spec) => spec.id)).toEqual([
      "wikilink",
    ]);
    expect(elementForType("tag")?.slash?.map((spec) => spec.id)).toEqual(["tag"]);
    expect(elementForType("link")?.slash).toBeUndefined();
  });
});

// ------------------------------------------------------- edit model

const schema = getSchema(buildExtensions(fakeHostRef()));
function stateOf(content: JSONContent[]) {
  const doc = schema.nodeFromJSON({
    type: "doc",
    content: [{ type: "paragraph", content }],
  });
  return EditorState.create({ schema, doc });
}
const text = (value: string, marks?: JSONContent["marks"]): JSONContent => ({
  type: "text",
  text: value,
  ...(marks ? { marks } : {}),
});

describe("wikiLinkEditTransaction", () => {
  const state = stateOf([
    text("见 "),
    { type: "wikiLink", attrs: { target: "旧笔记", heading: "章节", alias: null } },
    text(" 尾"),
  ]);
  // Paragraph content starts at 1; "见 " is 2 chars, atom at 3..4.
  const range = { from: 3, to: 4 };
  test("retarget + display name only change node attrs", () => {
    expect(wikiLinkAttrsAt(state, range)).toEqual({
      target: "旧笔记",
      heading: "章节",
      alias: null,
    });
    const tr = wikiLinkEditTransaction(state, range, {
      target: "folder/新笔记",
      heading: null,
      alias: "显示名",
    });
    expect(tr).not.toBeNull();
    const next = state.apply(tr!);
    expect(wikiLinkAttrsAt(next, range)).toEqual({
      target: "folder/新笔记",
      heading: null,
      alias: "显示名",
    });
    expect(next.doc.textBetween(1, next.doc.content.size - 1, "", "￼")).toContain("见 ");
  });
  test("empty target and stale range refuse", () => {
    expect(
      wikiLinkEditTransaction(state, range, { target: " ", heading: null, alias: null }),
    ).toBeNull();
    expect(
      wikiLinkEditTransaction(state, { from: 1, to: 2 }, {
        target: "x",
        heading: null,
        alias: null,
      }),
    ).toBeNull();
  });
});

describe("tagEditTransaction", () => {
  const state = stateOf([text("正文 #前端/react 后文")]);
  const range = { from: 4, to: 13 };
  test("rename replaces only the tag text", () => {
    expect(tagAtRange(state, range)).toBe("前端/react");
    const tr = tagEditTransaction(state, range, "后端");
    const next = state.apply(tr!);
    expect(next.doc.textBetween(1, next.doc.content.size - 1)).toBe("正文 #后端 后文");
  });
  test("normalizeTagInput strips # and refuses non-tags", () => {
    expect(normalizeTagInput("#前端/react")).toBe("前端/react");
    expect(normalizeTagInput(" 前端 ")).toBe("前端");
    expect(normalizeTagInput("有 空格")).toBeNull();
    expect(normalizeTagInput("123")).toBeNull();
    expect(normalizeTagInput("")).toBeNull();
    expect(tagEditTransaction(state, range, "有 空格")).toBeNull();
  });
});

describe("linkEditTransaction", () => {
  const state = stateOf([
    text("见 "),
    text("旧文本", [
      { type: "bold" },
      { type: "link", attrs: { href: "https://old.example", title: "标题" } },
    ]),
    text(" 尾"),
  ]);
  const range = { from: 3, to: 6 };
  test("href + display text change, title and bold survive", () => {
    expect(linkEditAt(state, range)).toEqual({
      href: "https://old.example",
      text: "旧文本",
    });
    const tr = linkEditTransaction(state, range, {
      href: "https://new.example",
      text: "新文本啊",
    });
    const next = state.apply(tr!);
    expect(linkEditAt(next, { from: 3, to: 7 })).toEqual({
      href: "https://new.example",
      text: "新文本啊",
    });
    const node = next.doc.resolve(3).nodeAfter;
    expect(node?.marks.map((mark) => mark.type.name).sort()).toEqual(["bold", "link"]);
    expect(node?.marks.find((mark) => mark.type.name === "link")?.attrs.title).toBe("标题");
  });
  test("href-only edit keeps the text; remove keeps text, drops mark", () => {
    const hrefOnly = state.apply(
      linkEditTransaction(state, range, { href: "https://x.example", text: "旧文本" })!,
    );
    expect(linkEditAt(hrefOnly, range)?.href).toBe("https://x.example");
    const removed = state.apply(linkRemoveTransaction(state, range)!);
    expect(removed.doc.textBetween(1, removed.doc.content.size - 1)).toBe("见 旧文本 尾");
    expect(linkEditAt(removed, range)).toBeNull();
  });
});

describe("picker data", () => {
  const note = (path: string, title: string, tags: string[] = [], aliases: string[] = []) =>
    ({
      id: path,
      path,
      title,
      frontmatter_format: "yaml",
      tags,
      dates: [],
      links: [],
      aliases,
    }) as never;
  const host = fakeHost({
    vault: {
      notes: [
        note("folder/笔记.md", "笔记", ["前端", "react"]),
        note("other/笔记.md", "另一篇", ["前端"], ["别名"]),
        note("日记.md", "日记", ["生活"]),
      ],
    },
  });
  test("note picker disambiguates same stems by full path", () => {
    const items = notePickerItems(host, "笔记");
    expect(items.map((item) => item.target)).toEqual(["folder/笔记", "other/笔记"]);
    expect(notePickerItems(host, "别名")[0]?.path).toBe("other/笔记.md");
    expect(notePickerItems(host, "不存在")).toEqual([]);
  });
  test("tag picker is most-used first and filters", () => {
    expect(tagPickerItems(host, "")).toEqual(["前端", "react", "生活"]);
    expect(tagPickerItems(host, "前")).toEqual(["前端"]);
    expect(tagPickerItems(host, "#生")).toEqual(["生活"]);
  });
});

describe("elementAtSelection", () => {
  test("wikilink atom, exact #tag and exact link ranges resolve", () => {
    const wiki = stateOf([
      text("见 "),
      { type: "wikiLink", attrs: { target: "笔记", heading: null, alias: null } },
    ]);
    const wikiSelected = EditorState.create({
      schema,
      doc: wiki.doc,
      selection: NodeSelection.create(wiki.doc, 3),
    });
    expect(elementAtSelection(wikiSelected)?.element.type).toBe("wikiLink");
    expect(elementAtSelection(wikiSelected)?.range).toEqual({ from: 3, to: 4 });

    const tagged = stateOf([text("正文 #前端 后文")]);
    const tagSelected = EditorState.create({
      schema,
      doc: tagged.doc,
      selection: TextSelection.create(tagged.doc, 4, 7),
    });
    expect(elementAtSelection(tagSelected)?.element.type).toBe("tag");

    const linked = stateOf([
      text("见 "),
      text("链接", [{ type: "link", attrs: { href: "https://example.com" } }]),
    ]);
    const linkSelected = EditorState.create({
      schema,
      doc: linked.doc,
      selection: TextSelection.create(linked.doc, 3, 5),
    });
    expect(elementAtSelection(linkSelected)?.element.type).toBe("link");
  });
  test("caret and partial/generic ranges resolve to nothing", () => {
    const state = stateOf([text("正文 #前端 后文")]);
    const caret = EditorState.create({
      schema,
      doc: state.doc,
      selection: TextSelection.create(state.doc, 5),
    });
    expect(elementAtSelection(caret)).toBeNull();
    const partial = EditorState.create({
      schema,
      doc: state.doc,
      selection: TextSelection.create(state.doc, 4, 6),
    });
    expect(elementAtSelection(partial)).toBeNull();
    const generic = EditorState.create({
      schema,
      doc: state.doc,
      selection: TextSelection.create(state.doc, 1, 3),
    });
    expect(elementAtSelection(generic)).toBeNull();
  });
});
