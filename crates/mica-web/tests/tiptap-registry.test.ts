// Slim element registry: static one-line-per-element list,
// click matrix derived from the definitions, slash / Turn-into
// entries generated from the elements, block matching by type
// with match overrides for list/image/mermaid.
import { describe, expect, test } from "bun:test";
import {
  CLICK_MATRIX,
  ELEMENTS,
  clickPolicyFor,
  elementForType,
  elementsForBlock,
  slashCatalogueSpecs,
  slashExtraSpecs,
  slashSpecById,
  turnIntoEntries,
} from "../src/components/tiptap/registry/registry";
import type { ElementContext } from "../src/components/tiptap/registry/types";

function blockCtx(name: string, attrs: Record<string, unknown> = {}): ElementContext {
  const node = {
    type: { name },
    attrs,
    descendants: () => false,
  };
  return {
    editor: undefined as never,
    host: undefined as never,
    block: { pos: 0, node: node as never },
    blocks: [],
    surface: "context",
  };
}

describe("element registry", () => {
  test("types are unique and every element declares a click policy", () => {
    const types = ELEMENTS.map((element) => element.type);
    expect(new Set(types).size).toBe(types.length);
    expect(types).toContain("callout");
    expect(types).toContain("table");
    for (const element of ELEMENTS) {
      expect(element.click?.policy).toBeDefined();
      expect(CLICK_MATRIX[element.type]).toBe(element.click?.policy);
    }
  });

  test("click matrix matches the tap model policies", () => {
    expect(clickPolicyFor("callout")).toBe("edit-first");
    expect(clickPolicyFor("wikiLink")).toBe("edit-first");
    expect(clickPolicyFor("blockMath")).toBe("two-stage");
    expect(clickPolicyFor("mermaid")).toBe("two-stage");
    expect(clickPolicyFor("image")).toBe("two-stage");
    expect(clickPolicyFor("toggleHeading")).toBe("activate");
    expect(clickPolicyFor("paragraph")).toBe("none");
    expect(clickPolicyFor("no-such-element")).toBe("none");
    // The callout editor popover rides on its click spec.
    expect(elementForType("callout")?.click?.editor).toBeDefined();
  });

  test("block matching defaults to type, match overrides widen/narrow", () => {
    expect(elementsForBlock(blockCtx("table")).map((e) => e.type)).toEqual(["table"]);
    expect(elementsForBlock(blockCtx("bulletList")).map((e) => e.type)).toEqual(["list"]);
    expect(elementsForBlock(blockCtx("taskList")).map((e) => e.type)).toEqual(["list"]);
    // Mermaid narrows codeBlock by language; plain code does not match it.
    expect(
      elementsForBlock(blockCtx("codeBlock", { language: "mermaid" })).map((e) => e.type),
    ).toEqual(["codeBlock", "mermaid"]);
    expect(
      elementsForBlock(blockCtx("codeBlock", { language: "rust" })).map((e) => e.type),
    ).toEqual(["codeBlock"]);
    // A paragraph without an image does not gain the image element.
    expect(elementsForBlock(blockCtx("paragraph")).map((e) => e.type)).toEqual([
      "paragraph",
    ]);
  });

  test("slash catalogue and extras are generated in order, ids unique", () => {
    const catalogue = slashCatalogueSpecs();
    const extras = slashExtraSpecs();
    const ids = [...catalogue, ...extras].map((spec) => spec.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(catalogue.map((spec) => spec.order)).toEqual(
      [...catalogue.map((spec) => spec.order)].sort((a, b) => a - b),
    );
    expect(catalogue[0].id).toBe("h1");
    expect(extras.map((spec) => spec.id)).toEqual([
      "toc",
      "toggle",
      "linkCard",
      "file",
      "upload",
    ]);
    expect(slashSpecById("callout")?.group).toBe("extended");
    expect(slashSpecById("nope")).toBeUndefined();
  });

  test("turn-into entries cover the historical list in order", () => {
    expect(turnIntoEntries().map((entry) => entry.id)).toEqual([
      "p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "todo",
      "quote", "callout", "code", "math", "divider", "table",
    ]);
  });
});
