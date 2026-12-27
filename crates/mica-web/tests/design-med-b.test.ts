import { describe, expect, test } from "bun:test";
import { healthIssueCount } from "../src/lib/health";
import { diffLineCounts } from "../src/lib/historyDiff";
import { buildSavePayload, isDirty, type SaveBaseline } from "../src/lib/saveQueue";
import { resolveTemplateVars } from "../src/lib/templateFields";
import type { AuditReport } from "../src/lib/types";

function report(overrides: Partial<AuditReport["summary"]>): AuditReport {
  return {
    summary: {
      total_notes: 10,
      broken_link_count: 0,
      ambiguous_link_count: 0,
      orphan_count: 0,
      isolated_count: 0,
      missing_asset_count: 0,
      diagnostic_count: 0,
      ...overrides,
    },
    broken_links: [],
    ambiguous_links: [],
    orphan_notes: [],
    isolated_notes: [],
    missing_assets: [],
    parse_diagnostics: [],
  };
}

describe("health badge calibre", () => {
  test("isolated notes are not double-counted with orphans", () => {
    expect(
      healthIssueCount(
        report({ broken_link_count: 1, orphan_count: 3, isolated_count: 2, missing_asset_count: 1 }),
      ),
    ).toBe(5);
  });
  test("empty report counts zero", () => {
    expect(healthIssueCount(report({}))).toBe(0);
    expect(healthIssueCount(null)).toBe(0);
  });
});

describe("history diff line counts", () => {
  test("added and removed lines", () => {
    expect(diffLineCounts("a\nb\nc", "a\nx\nc\nd")).toEqual({ added: 2, removed: 1 });
  });
  test("identical and empty", () => {
    expect(diffLineCounts("a\nb", "a\nb")).toEqual({ added: 0, removed: 0 });
    expect(diffLineCounts("", "a\nb")).toEqual({ added: 2, removed: 0 });
  });
});

describe("source mode whole-file save", () => {
  const baseline: SaveBaseline = {
    title: "T",
    icon: "",
    cover: "",
    tags: [],
    aliases: [],
    prefix: "---\ntitle: T\n---\n",
    body: "hello\n",
    hash: "abc",
  };
  const fields = {
    title: "T",
    icon: "",
    cover: "",
    tags: [],
    aliases: [],
    body: "hello\n",
  };
  test("unchanged whole file is clean", () => {
    const current = { ...fields, sourceText: "---\ntitle: T\n---\nhello\n" };
    expect(isDirty(current, baseline)).toBe(false);
    expect(buildSavePayload(current, baseline, false)).toBeNull();
  });
  test("frontmatter edit saves as content with CAS hash", () => {
    const current = { ...fields, sourceText: "---\ntitle: U\n---\nhello\n" };
    expect(isDirty(current, baseline)).toBe(true);
    expect(buildSavePayload(current, baseline, false)).toEqual({
      content: "---\ntitle: U\n---\nhello\n",
      expected_hash: "abc",
    });
  });
});

describe("template preview variables", () => {
  test("date/title resolve, cursor becomes caret marker", () => {
    const out = resolveTemplateVars("# {{title}} {{date:YYYY}} {{cursor}}", "en", "My Note");
    expect(out).toContain("# My Note");
    expect(out).toContain(String(new Date().getFullYear()));
    expect(out).toContain("\uE000");
    expect(out).not.toContain("{{");
  });
});
