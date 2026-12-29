// External-link click/hover policy fixes: explicit-open href
// classification, reading-mode double-dispatch de-duplication,
// hover-toolbar guards, edit attr preservation, adjacent-link
// ranges. Behavioural evidence: headless Chromium against the
// production build with a mock API (see branch report).
import { describe, expect, test } from "bun:test";
import { MarkdownManager } from "@tiptap/markdown";
import { getSchema } from "@tiptap/core";
import { buildExtensions } from "../src/components/tiptap/build";
import { fakeHostRef } from "./fakeHost";
import {
  hoverToolbarAllowed,
  isDuplicateReadingOpen,
  linkOpenAction,
  linkRangeAt,
  mergedLinkAttrs,
} from "../src/components/tiptap/linkhover";

describe("linkOpenAction (explicit open classification)", () => {
  test("web/mail/phone and protocol-relative open externally", () => {
    expect(linkOpenAction("https://example.com/x")).toEqual({
      kind: "external",
      href: "https://example.com/x",
    });
    expect(linkOpenAction("mailto:a@b.c").kind).toBe("external");
    expect(linkOpenAction("//example.com")).toEqual({
      kind: "external",
      href: "https://example.com",
    });
  });
  test("relative .md is a note, other relative targets are assets", () => {
    expect(linkOpenAction("other.md")).toEqual({ kind: "note", href: "other.md" });
    expect(linkOpenAction("../folder/Note.md#h").kind).toBe("note");
    // Must not resolve against the /note/<path> route (broken SPA
    // tab); the caller sends assets through the vault resolver.
    expect(linkOpenAction("attachments/pic.png")).toEqual({
      kind: "asset",
      href: "attachments/pic.png",
    });
  });
  test("fragments and empty hrefs are inert, unsafe schemes refused", () => {
    expect(linkOpenAction("#section").kind).toBe("inert");
    expect(linkOpenAction("").kind).toBe("inert");
    expect(linkOpenAction("  ").kind).toBe("inert");
    expect(linkOpenAction("javascript:alert(1)").kind).toBe("unsafe");
    expect(linkOpenAction("data:text/html,x").kind).toBe("unsafe");
    expect(linkOpenAction("java\tscript:alert(1)").kind).toBe("unsafe");
  });
});

describe("isDuplicateReadingOpen", () => {
  const first = { href: "https://example.com", x: 100, y: 50, at: 1000 };
  test("same href/spot within the window is the same gesture", () => {
    // Touch tap: PM dispatches handleClick from the synthetic
    // mousedown and again from click, a few ms apart.
    expect(
      isDuplicateReadingOpen(first, { ...first, at: 1016 }),
    ).toBe(true);
    expect(
      isDuplicateReadingOpen(first, { ...first, x: 108, at: 1400 }),
    ).toBe(true);
  });
  test("later, elsewhere, or another link is a new open", () => {
    expect(isDuplicateReadingOpen(first, { ...first, at: 2000 })).toBe(false);
    expect(isDuplicateReadingOpen(first, { ...first, x: 200, at: 1100 })).toBe(false);
    expect(
      isDuplicateReadingOpen(first, { ...first, href: "https://other.example", at: 1100 }),
    ).toBe(false);
    expect(isDuplicateReadingOpen(null, first)).toBe(false);
  });
});

describe("hoverToolbarAllowed", () => {
  test("only with a collapsed selection and a fine pointer", () => {
    expect(hoverToolbarAllowed({ selectionEmpty: true, finePointer: true })).toBe(true);
    // Selection toolbar owns the non-empty-selection state.
    expect(hoverToolbarAllowed({ selectionEmpty: false, finePointer: true })).toBe(false);
    // Touch tap synthetic mouseover must not pop the desktop bar.
    expect(hoverToolbarAllowed({ selectionEmpty: true, finePointer: false })).toBe(false);
  });
});

describe("mergedLinkAttrs", () => {
  test("editing the URL preserves title/target/rel", () => {
    expect(
      mergedLinkAttrs(
        { href: "https://old.example", title: "Doc", target: "_blank", rel: "noopener" },
        "https://new.example",
      ),
    ).toEqual({
      href: "https://new.example",
      title: "Doc",
      target: "_blank",
      rel: "noopener",
    });
    expect(mergedLinkAttrs(null, "https://new.example")).toEqual({
      href: "https://new.example",
    });
  });
});

describe("linkRangeAt with adjacent links", () => {
  const extensions = buildExtensions(fakeHostRef());
  const schema = getSchema(extensions);
  const manager = new MarkdownManager({
    extensions,
    indentation: { style: "space", size: 2 },
  });
  const doc = schema.nodeFromJSON(
    manager.parse("[one](https://one.example) [two](https://two.example) end"),
  );
  const posOf = (text: string) => {
    let pos = -1;
    doc.descendants((node, at) => {
      if (pos < 0 && node.isText && node.text === text) pos = at;
      return pos < 0;
    });
    return pos;
  };
  test("each adjacent link resolves to its own range", () => {
    const one = linkRangeAt(doc, posOf("one") + 1);
    expect(one?.href).toBe("https://one.example");
    expect(doc.textBetween(one?.from ?? 0, one?.to ?? 0)).toBe("one");
    const two = linkRangeAt(doc, posOf("two") + 1);
    expect(two?.href).toBe("https://two.example");
    expect(doc.textBetween(two?.from ?? 0, two?.to ?? 0)).toBe("two");
  });
  test("plain text after the links has no range", () => {
    expect(linkRangeAt(doc, posOf(" end") + 2)).toBeNull();
  });
});
