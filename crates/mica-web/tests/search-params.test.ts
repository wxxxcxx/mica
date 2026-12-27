// Search-param serialization: clean URLs (?q=123, not ?q=%22123%22)
// with exact round-trips for the shapes Mica puts in the URL.
import { describe, expect, test } from "bun:test";
import { parseSearchParams, stringifySearchParams } from "../src/lib/searchParams";

describe("stringifySearchParams", () => {
  test("numeric-looking query stays clean", () => {
    expect(stringifySearchParams({ q: "123" })).toBe("?q=123");
  });

  test("plain and CJK queries stay readable", () => {
    expect(stringifySearchParams({ q: "hello" })).toBe("?q=hello");
    expect(stringifySearchParams({ q: "笔记" })).toBe("?q=%E7%AC%94%E8%AE%B0");
  });

  test("empty search is an empty string, nullish values are dropped", () => {
    expect(stringifySearchParams({})).toBe("");
    expect(stringifySearchParams({ q: undefined, other: null })).toBe("");
  });

  test("numbers and booleans use their string form", () => {
    expect(stringifySearchParams({ page: 2, exact: true })).toBe("?page=2&exact=true");
  });

  test("arrays repeat the key", () => {
    expect(stringifySearchParams({ tag: ["a", "b"] })).toBe("?tag=a&tag=b");
  });
});

describe("parseSearchParams", () => {
  test("values parse back as literal strings", () => {
    expect(parseSearchParams("?q=123")).toEqual({ q: "123" });
    expect(parseSearchParams("q=true")).toEqual({ q: "true" });
    expect(parseSearchParams("")).toEqual({});
  });

  test("repeated keys parse as arrays", () => {
    expect(parseSearchParams("?tag=a&tag=b")).toEqual({ tag: ["a", "b"] });
  });
});

describe("round-trip", () => {
  test("JSON-looking queries survive unchanged", () => {
    for (const q of ["123", '"123"', "true", "null", "[x]", '{"a":1}', "-4.5", "#tag", "a b", "a&b=c"]) {
      expect(parseSearchParams(stringifySearchParams({ q }))).toEqual({ q });
    }
  });

  test("mixed shapes round-trip to their string forms", () => {
    const parsed = parseSearchParams(stringifySearchParams({ q: "x", page: 2, tag: ["a", "b"] }));
    expect(parsed).toEqual({ q: "x", page: "2", tag: ["a", "b"] });
  });
});
