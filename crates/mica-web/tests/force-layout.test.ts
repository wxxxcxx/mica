import { describe, expect, test } from "bun:test";
import { stepForceLayout, type ForceNodeState } from "@/lib/forceLayout";
import { errorMessage } from "@/lib/errorMessage";

const options = {
  width: 200,
  height: 200,
  alpha: 1,
  repulsion: 2600,
  minDist2: 60,
  springLength: 74,
  springStrength: 0.03,
  centerStrength: 0.01,
  damping: 0.82,
};

describe("stepForceLayout", () => {
  test("repels unconnected nodes apart", () => {
    const positions = new Map<string, ForceNodeState>([
      ["a", { x: 90, y: 100, vx: 0, vy: 0 }],
      ["b", { x: 110, y: 100, vx: 0, vy: 0 }],
    ]);
    stepForceLayout({ nodes: [{ id: "a" }, { id: "b" }], edges: [] }, positions, options);
    expect(positions.get("a")!.x).toBeLessThan(90);
    expect(positions.get("b")!.x).toBeGreaterThan(110);
  });

  test("pinned nodes stay put and bounds clamp movement", () => {
    const positions = new Map<string, ForceNodeState>([
      ["a", { x: 100, y: 100, vx: 5, vy: 5 }],
      ["b", { x: 199, y: 100, vx: 50, vy: 0 }],
    ]);
    stepForceLayout({ nodes: [{ id: "a" }, { id: "b" }], edges: [] }, positions, {
      ...options,
      pinned: (id) => id === "a",
      bounds: { minX: 16, maxX: 184, minY: 14, maxY: 182 },
    });
    expect(positions.get("a")).toEqual({ x: 100, y: 100, vx: 0, vy: 0 });
    expect(positions.get("b")!.x).toBeLessThanOrEqual(184);
  });
});

describe("errorMessage", () => {
  test("uses Error message, falls back otherwise", () => {
    expect(errorMessage(new Error("boom"), "Failed")).toBe("boom");
    expect(errorMessage("nope", "Failed")).toBe("Failed");
    expect(errorMessage(undefined, "Failed")).toBe("Failed");
  });
});
