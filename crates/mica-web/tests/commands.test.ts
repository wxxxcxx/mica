import { describe, expect, test } from "bun:test";
import { buildCommands, matchCommands } from "../src/components/commands";

const actions = {
  onNavigate: () => {},
  onNewNote: () => {},
  onReindex: () => {},
  onToggleTheme: () => {},
  onToggleSource: () => {},
};

describe("shared command list (search page + command palette)", () => {
  test("both surfaces get the same commands; palette adds full-text entry", () => {
    const search = buildCommands("en", "light", "", actions);
    const palette = buildCommands("en", "light", "rust", {
      ...actions,
      onOpenFullSearch: () => {},
    });
    expect(search.map((c) => c.key)).toEqual(
      palette.map((c) => c.key).filter((key) => key !== "full-search"),
    );
    expect(search.some((c) => c.key === "files")).toBe(true);
  });

  test("matching covers label, hint and keywords in both languages", () => {
    const zh = buildCommands("zh", "dark", "", actions);
    expect(matchCommands(zh, "回收站").map((c) => c.key)).toContain("trash");
    expect(matchCommands(zh, "graph").map((c) => c.key)).toContain("graph");
    expect(matchCommands(zh, "")).toHaveLength(zh.length);
  });
});
