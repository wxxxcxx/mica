import { describe, expect, test } from "bun:test";
import { formatCaptureTime, formatInboxDay } from "../src/lib/format";
import { DEFAULT_PREFS, type Prefs } from "../src/lib/prefs";

const en: Prefs = { ...structuredClone(DEFAULT_PREFS), language: "en", timezone: "Asia/Shanghai" };
const zh: Prefs = { ...structuredClone(DEFAULT_PREFS), language: "zh", timezone: "Asia/Shanghai" };

describe("formatInboxDay", () => {
  test("older days use month/day label plus full date", () => {
    expect(formatInboxDay("2026-12-24", en)).toEqual({ label: "Dec 24", date: "Dec 24, 2026" });
    expect(formatInboxDay("2026-12-24", zh)).toEqual({ label: "12月24日", date: "2026-12-24" });
  });

  test("today and yesterday are relative in the display time zone", () => {
    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
    expect(formatInboxDay(today, en).label).toBe("Today");
    expect(formatInboxDay(today, zh).label).toBe("今天");
    const yesterday = new Date(Date.parse(`${today}T12:00:00Z`) - 86400000)
      .toISOString()
      .slice(0, 10);
    expect(formatInboxDay(yesterday, en).label).toBe("Yesterday");
    expect(formatInboxDay(yesterday, zh).label).toBe("昨天");
  });

  test("non-date group keys pass through", () => {
    expect(formatInboxDay("unknown", en)).toEqual({ label: "unknown", date: "unknown" });
  });
});

describe("formatCaptureTime", () => {
  test("relative format is clock time plus age", () => {
    // 13:41 UTC is 21:41 in Asia/Shanghai.
    const text = formatCaptureTime("2026-12-24T13:41:00Z", en);
    expect(text.startsWith("21:41 · ")).toBe(true);
    expect(text.endsWith("ago")).toBe(true);
  });

  test("absolute format is the full date-time", () => {
    const prefs: Prefs = { ...en, dateFormat: "absolute" };
    expect(formatCaptureTime("2026-12-24T13:41:00Z", prefs)).toContain("21:41");
  });

  test("missing or invalid values degrade gracefully", () => {
    expect(formatCaptureTime(null, en)).toBe("—");
    expect(formatCaptureTime("not-a-date", en)).toBe("not-a-date");
  });
});
