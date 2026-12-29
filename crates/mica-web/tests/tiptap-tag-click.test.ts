// #tag click behaviour: editing-first like external links (plain
// click places the caret, Mod/middle click opens the #tag search),
// reading plain click opens, selection gestures never navigate,
// nested tags resolve whole, and completion only opens on typing.
import { describe, expect, test } from "bun:test";
import { getSchema, type JSONContent } from "@tiptap/core";
import { buildExtensions } from "../src/components/tiptap/build";
import { fakeHostRef } from "./fakeHost";
import {
  scanTagDecorations,
  tagClickOpens,
  tagRangeAtSelection,
} from "../src/components/tiptap/extensions";
import { completionShouldShow, findTags } from "../src/components/tiptap/completion";

const extensions = buildExtensions(fakeHostRef());
const schema = getSchema(extensions);

function docOf(...blocks: JSONContent[]) {
  return schema.nodeFromJSON({ type: "doc", content: blocks });
}
const paragraph = (content: JSONContent[]): JSONContent => ({ type: "paragraph", content });
const text = (value: string, marks?: JSONContent["marks"]): JSONContent => ({
  type: "text",
  text: value,
  ...(marks ? { marks } : {}),
});

describe("tagClickOpens policy", () => {
  test("editing: plain click/tap places the caret, never navigates", () => {
    expect(tagClickOpens({ button: 0 }, false)).toBe(false);
    expect(tagClickOpens({}, false)).toBe(false);
  });

  test("editing: Mod-click and middle click open the search", () => {
    expect(tagClickOpens({ button: 0, metaKey: true }, false)).toBe(true);
    expect(tagClickOpens({ button: 0, ctrlKey: true }, false)).toBe(true);
    expect(tagClickOpens({ button: 1 }, false)).toBe(true);
  });

  test("reading: plain click/tap and middle click open the search", () => {
    expect(tagClickOpens({ button: 0 }, true)).toBe(true);
    expect(tagClickOpens({ button: 0, metaKey: true }, true)).toBe(true);
    expect(tagClickOpens({ button: 1 }, true)).toBe(true);
  });

  test("shift/alt selection gestures never navigate, either mode", () => {
    expect(tagClickOpens({ button: 0, shiftKey: true }, false)).toBe(false);
    expect(tagClickOpens({ button: 0, shiftKey: true }, true)).toBe(false);
    expect(tagClickOpens({ button: 0, shiftKey: true, metaKey: true }, false)).toBe(false);
    expect(tagClickOpens({ button: 0, altKey: true }, false)).toBe(false);
    expect(tagClickOpens({ button: 0, altKey: true }, true)).toBe(false);
  });

  test("right click never navigates", () => {
    expect(tagClickOpens({ button: 2 }, false)).toBe(false);
    expect(tagClickOpens({ button: 2 }, true)).toBe(false);
  });
});

describe("nested tags", () => {
  test("findTags keeps #a/b/c whole, trailing separators are prose", () => {
    expect(findTags("见 #前端/react 后文").map((tag) => tag.tag)).toEqual(["前端/react"]);
    expect(findTags("#a/b/c、#a/b- 后").map((tag) => tag.tag)).toEqual(["a/b/c", "a/b"]);
  });

  test("decoration carries the whole nested tag", () => {
    const doc = docOf(paragraph([text("正文 #前端/react 后文")]));
    const decorations = scanTagDecorations(doc, 0, doc.content.size);
    expect(decorations).toHaveLength(1);
    expect(decorations[0].spec.tag).toBe("前端/react");
    expect(doc.textBetween(decorations[0].from, decorations[0].to)).toBe("#前端/react");
  });

  test("no decoration in heading, inline code, or link text", () => {
    const doc = docOf(
      { type: "heading", attrs: { level: 2 }, content: [text("标题 #不是标签")] },
      paragraph([
        text("#代码", [{ type: "code" }]),
        text(" "),
        text("#链接", [{ type: "link", attrs: { href: "https://example.com" } }]),
        text(" #真标签"),
      ]),
    );
    const decorations = scanTagDecorations(doc, 0, doc.content.size);
    expect(decorations.map((decoration) => decoration.spec.tag)).toEqual(["真标签"]);
  });
});

describe("tagRangeAtSelection", () => {
  // Paragraph text: 正文 #前端/react 后文 (tag at doc positions 4..13)
  const doc = docOf(paragraph([text("正文 #前端/react 后文")]));

  test("caret inside the tag reports the whole nested tag", () => {
    expect(tagRangeAtSelection(doc, 6, 6)?.tag).toBe("前端/react");
    // Caret at the tag end (typing would extend it) still counts.
    expect(tagRangeAtSelection(doc, 13, 13)?.tag).toBe("前端/react");
  });

  test("caret before the # or in plain text reports nothing", () => {
    expect(tagRangeAtSelection(doc, 4, 4)).toBeNull();
    expect(tagRangeAtSelection(doc, 2, 2)).toBeNull();
    expect(tagRangeAtSelection(doc, 15, 15)).toBeNull();
  });

  test("word selection inside the tag (double-click) reports whole tag", () => {
    // Double-clicking 前端 selects just that segment.
    expect(tagRangeAtSelection(doc, 5, 7)?.tag).toBe("前端/react");
    expect(tagRangeAtSelection(doc, 8, 13)?.tag).toBe("前端/react");
  });

  test("selection not touching the tag reports nothing", () => {
    expect(tagRangeAtSelection(doc, 1, 3)).toBeNull();
    expect(tagRangeAtSelection(doc, 14, 16)).toBeNull();
  });
});

describe("completionShouldShow", () => {
  test("typing opens the menu", () => {
    expect(
      completionShouldShow({ docChanged: true, rangeFrom: 5, activeRangeFrom: null }),
    ).toBe(true);
  });

  test("clicking/arrowing into existing trigger text does not open it", () => {
    expect(
      completionShouldShow({ docChanged: false, rangeFrom: 5, activeRangeFrom: null }),
    ).toBe(false);
  });

  test("caret move inside the open menu's range keeps it open", () => {
    expect(
      completionShouldShow({ docChanged: false, rangeFrom: 5, activeRangeFrom: 5 }),
    ).toBe(true);
  });

  test("clicking from one tag into another does not reopen it there", () => {
    expect(
      completionShouldShow({ docChanged: false, rangeFrom: 20, activeRangeFrom: 5 }),
    ).toBe(false);
  });
});
