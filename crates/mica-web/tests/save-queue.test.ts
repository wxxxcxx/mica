// Save-queue / unload-planning suite: the decisions behind EditorView
// autosave (PATCH + expected_hash CAS), including the page-close races
// that used to drop the last edits silently.
import { describe, expect, test } from "bun:test";
import {
  buildSavePayload,
  isDirty,
  KEEPALIVE_LIMIT_BYTES,
  payloadBytes,
  planUnloadSave,
  SaveQueue,
  type SaveBaseline,
  type SaveFields,
} from "../src/lib/saveQueue";

const baseline: SaveBaseline = {
  title: "Old title",
  icon: "",
  cover: "",
  tags: ["a"],
  aliases: [],
  body: "hello\n",
  hash: "hash-1",
};
const fields = (patch: Partial<SaveFields> = {}): SaveFields => ({
  title: baseline.title,
  icon: baseline.icon,
  cover: baseline.cover,
  tags: [...baseline.tags],
  aliases: [...baseline.aliases],
  body: baseline.body,
  ...patch,
});

describe("isDirty / buildSavePayload", () => {
  test("unchanged fields are clean and build no payload", () => {
    expect(isDirty(fields(), baseline)).toBe(false);
    expect(buildSavePayload(fields(), baseline, false)).toBeNull();
  });

  test("cleared title is dirty and persists as empty title", () => {
    const current = fields({ title: "" });
    expect(isDirty(current, baseline)).toBe(true);
    expect(buildSavePayload(current, baseline, false)).toEqual({
      frontmatter: { title: "" },
      expected_hash: "hash-1",
    });
    // Whitespace-only clears too.
    expect(buildSavePayload(fields({ title: "  " }), baseline, false)?.frontmatter).toEqual({
      title: "",
    });
  });

  test("body edit carries CAS hash; overwrite drops it", () => {
    const current = fields({ body: "hello world\n" });
    expect(buildSavePayload(current, baseline, false)).toEqual({
      body: "hello world\n",
      expected_hash: "hash-1",
    });
    expect(buildSavePayload(current, baseline, true)).toEqual({ body: "hello world\n" });
  });

  test("pure tag reorder is not dirty (no payload exists for it)", () => {
    const base: SaveBaseline = { ...baseline, tags: ["a", "b"] };
    const current = fields({ tags: ["b", "a"] });
    expect(isDirty(current, base)).toBe(false);
    expect(buildSavePayload(current, base, false)).toBeNull();
  });

  test("tag/alias diffs and cleared icon/cover", () => {
    const base: SaveBaseline = { ...baseline, icon: "🪨", cover: "preset:x", aliases: ["old"] };
    const current = fields({ tags: ["a", "b"], aliases: [], icon: "", cover: "" });
    expect(buildSavePayload(current, base, false)?.frontmatter).toEqual({
      add_tags: ["b"],
      remove_aliases: ["old"],
      cover: null,
      icon: null,
    });
  });
});

describe("planUnloadSave", () => {
  const json = (body: string) => JSON.stringify({ body, expected_hash: "hash-1" });

  test("clean or payload-less unload does nothing", () => {
    expect(planUnloadSave({ dirty: false, conflict: false, payloadJson: null, inFlightJson: null }))
      .toEqual({ action: "none" });
    expect(planUnloadSave({ dirty: true, conflict: false, payloadJson: null, inFlightJson: null }))
      .toEqual({ action: "none" });
  });

  test("latest edits send keepalive when nothing is in flight", () => {
    const payloadJson = json("newest\n");
    expect(planUnloadSave({ dirty: true, conflict: false, payloadJson, inFlightJson: null }))
      .toEqual({ action: "send", json: payloadJson });
  });

  test("identical in-flight payload needs no second send", () => {
    const payloadJson = json("same\n");
    expect(
      planUnloadSave({ dirty: true, conflict: false, payloadJson, inFlightJson: payloadJson }),
    ).toEqual({ action: "none" });
  });

  test("edit during in-flight save blocks unload (same-hash race)", () => {
    // The in-flight save and the newer payload share expected_hash;
    // sending both means the second to land 409s, so unload must
    // prompt and let the queue serialize instead.
    expect(
      planUnloadSave({
        dirty: true,
        conflict: false,
        payloadJson: json("newer\n"),
        inFlightJson: json("older\n"),
      }),
    ).toEqual({ action: "blocked", reason: "in-flight" });
  });

  test("oversized payload blocks unload instead of silent drop", () => {
    const payloadJson = json("x".repeat(KEEPALIVE_LIMIT_BYTES));
    expect(payloadBytes(payloadJson)).toBeGreaterThan(KEEPALIVE_LIMIT_BYTES);
    expect(planUnloadSave({ dirty: true, conflict: false, payloadJson, inFlightJson: null }))
      .toEqual({ action: "blocked", reason: "too-large" });
    // Even when the identical oversized payload is already in flight
    // (it cannot be keepalive, so closing may kill it).
    expect(
      planUnloadSave({ dirty: true, conflict: false, payloadJson, inFlightJson: payloadJson }),
    ).toEqual({ action: "blocked", reason: "too-large" });
  });

  test("unresolved conflict blocks unload and never sends", () => {
    expect(
      planUnloadSave({ dirty: true, conflict: true, payloadJson: json("mine\n"), inFlightJson: null }),
    ).toEqual({ action: "blocked", reason: "conflict" });
  });

  test("payloadBytes counts UTF-8 bytes, not UTF-16 units", () => {
    expect(payloadBytes("中文")).toBe(6);
  });
});

describe("SaveQueue", () => {
  test("requests during a save coalesce into one follow-up", async () => {
    const calls: boolean[] = [];
    let release: (() => void) | null = null;
    let unsaved = true;
    const queue = new SaveQueue(
      (overwrite) => {
        calls.push(overwrite);
        if (calls.length === 1) {
          return new Promise<boolean>((resolve) => {
            release = () => resolve(true);
          });
        }
        unsaved = false;
        return Promise.resolve(true);
      },
      () => unsaved,
    );
    const first = queue.request();
    const second = queue.request();
    const third = queue.request();
    expect(second).toBe(first);
    expect(third).toBe(first);
    release!();
    expect(await first).toBe(true);
    // Initial save + exactly one coalesced follow-up.
    expect(calls).toEqual([false, false]);
    expect(queue.isRunning).toBe(false);
  });

  test("follow-up is skipped when the in-flight save covered everything", async () => {
    let calls = 0;
    const queue = new SaveQueue(
      () => {
        calls += 1;
        return Promise.resolve(true);
      },
      () => false,
    );
    await queue.request();
    expect(calls).toBe(1);
  });

  test("overwrite request is sticky across coalescing", async () => {
    const calls: boolean[] = [];
    let release: (() => void) | null = null;
    const queue = new SaveQueue(
      (overwrite) => {
        calls.push(overwrite);
        if (calls.length === 1) {
          return new Promise<boolean>((resolve) => {
            release = () => resolve(true);
          });
        }
        return Promise.resolve(true);
      },
      () => true,
    );
    const run = queue.request();
    void queue.request(true);
    void queue.request();
    release!();
    await run;
    expect(calls).toEqual([false, true]);
  });

  test("failure stops the queue instead of looping", async () => {
    let calls = 0;
    let release: (() => void) | null = null;
    const queue = new SaveQueue(
      () => {
        calls += 1;
        return new Promise<boolean>((resolve) => {
          release = () => resolve(false);
        });
      },
      () => true,
    );
    const run = queue.request();
    void queue.request();
    void queue.request();
    release!();
    expect(await run).toBe(false);
    expect(calls).toBe(1);
    // A later request starts a fresh run.
    const retry = queue.request();
    release!();
    expect(await retry).toBe(false);
    expect(calls).toBe(2);
  });

  test("whenIdle resolves true when nothing runs", async () => {
    const queue = new SaveQueue(() => Promise.resolve(true), () => false);
    expect(await queue.whenIdle()).toBe(true);
  });
});
