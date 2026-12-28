// Vault store suite: partial failure, request merging, generation
// guard, scoped invalidation, 401 and offline semantics. The store
// is driven through a fake adapter — no api singleton, no network.
import { describe, expect, test } from "bun:test";
import { ApiError } from "../src/lib/api";
import {
  createVaultStore,
  VAULT_COLLECTIONS,
  type VaultAdapter,
  type VaultCollection,
  type VaultData,
} from "../src/lib/vaultStore";
import type { NoteSummary } from "../src/lib/types";

const note = (path: string): NoteSummary => ({
  id: path,
  path,
  title: path,
  frontmatter_format: "yaml",
  tags: [],
  dates: [],
  links: [],
});

const empty: VaultData = {
  notes: [],
  folders: [],
  tags: [],
  attachments: [],
  index: null,
  audit: null,
  inbox: [],
  templates: [],
  trash: [],
};

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
};
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Adapter whose loaders resolve empty data unless overridden;
 *  counts every call per collection. */
function fakeAdapter(overrides: Partial<VaultAdapter> = {}) {
  const calls = Object.fromEntries(VAULT_COLLECTIONS.map((name) => [name, 0])) as Record<
    VaultCollection,
    number
  >;
  const adapter = {} as VaultAdapter;
  for (const name of VAULT_COLLECTIONS) {
    adapter[name] = ((signal: AbortSignal) => {
      calls[name] += 1;
      const override = overrides[name];
      return override ? override(signal) : Promise.resolve(empty[name]);
    }) as never;
  }
  return { adapter, calls };
}

const tick = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

describe("partial failure", () => {
  test("one failing collection keeps the others and does not report offline", async () => {
    const { adapter } = fakeAdapter({
      notes: async () => [note("a.md")],
      tags: async () => {
        throw new ApiError(500, "tags broken");
      },
    });
    const store = createVaultStore(adapter);
    await store.refresh();
    const snap = store.snapshot();
    expect(snap.notes.data.map((n) => n.path)).toEqual(["a.md"]);
    expect(snap.notes.ready).toBe(true);
    expect(snap.tags.ready).toBe(true);
    expect(snap.tags.error?.message).toBe("tags broken");
    expect(snap.templates.ready).toBe(true);
    expect(snap.offline).toBe(false);
  });

  test("ready flips per collection, not vault-wide", async () => {
    const tagsGate = deferred<VaultData["tags"]>();
    const { adapter } = fakeAdapter({ tags: () => tagsGate.promise });
    const store = createVaultStore(adapter);
    const pending = store.refresh();
    await tick();
    expect(store.snapshot().notes.ready).toBe(true);
    expect(store.snapshot().tags.ready).toBe(false);
    tagsGate.resolve([]);
    await pending;
    expect(store.snapshot().tags.ready).toBe(true);
  });

  test("a later failure retains previous data; next success clears the error", async () => {
    let fail = false;
    const { adapter } = fakeAdapter({
      notes: async () => {
        if (fail) throw new ApiError(500, "boom");
        return [note("keep.md")];
      },
    });
    const store = createVaultStore(adapter);
    await store.refresh(["notes"]);
    fail = true;
    await store.invalidate(["notes"]);
    expect(store.snapshot().notes.data.map((n) => n.path)).toEqual(["keep.md"]);
    expect(store.snapshot().notes.error?.message).toBe("boom");
    fail = false;
    await store.invalidate(["notes"]);
    expect(store.snapshot().notes.error).toBeNull();
  });
});

describe("offline semantics", () => {
  test("transport failure across the batch reports offline; recovery clears it", async () => {
    let down = true;
    const overrides = Object.fromEntries(
      VAULT_COLLECTIONS.map((name) => [
        name,
        async () => {
          if (down) throw new TypeError("fetch failed");
          return empty[name];
        },
      ]),
    ) as Partial<VaultAdapter>;
    const { adapter } = fakeAdapter(overrides);
    const store = createVaultStore(adapter);
    await store.refresh();
    expect(store.snapshot().offline).toBe(true);
    expect(store.snapshot().notes.ready).toBe(true);
    down = false;
    await store.refresh();
    expect(store.snapshot().offline).toBe(false);
  });

  test("all-HTTP-error batch is a broken server, not offline", async () => {
    const overrides = Object.fromEntries(
      VAULT_COLLECTIONS.map((name) => [
        name,
        async () => {
          throw new ApiError(502, "bad gateway");
        },
      ]),
    ) as Partial<VaultAdapter>;
    const store = createVaultStore(fakeAdapter(overrides).adapter);
    await store.refresh();
    expect(store.snapshot().offline).toBe(false);
    expect(store.snapshot().notes.error?.message).toBe("bad gateway");
  });
});

describe("401 semantics", () => {
  test("401 leaves entries untouched so post-login skeletons still show", async () => {
    let authed = false;
    const overrides = Object.fromEntries(
      VAULT_COLLECTIONS.map((name) => [
        name,
        async () => {
          if (!authed) throw new ApiError(401, "unauthorized");
          return empty[name];
        },
      ]),
    ) as Partial<VaultAdapter>;
    const store = createVaultStore(fakeAdapter(overrides).adapter);
    await store.refresh();
    for (const name of VAULT_COLLECTIONS) {
      expect(store.snapshot()[name].ready).toBe(false);
      expect(store.snapshot()[name].error).toBeNull();
    }
    expect(store.snapshot().offline).toBe(false);
    authed = true;
    await store.refresh();
    expect(store.snapshot().notes.ready).toBe(true);
  });
});

describe("request merging", () => {
  test("concurrent refreshes merge into one request per collection", async () => {
    const gate = deferred<VaultData["notes"]>();
    const { adapter, calls } = fakeAdapter({ notes: () => gate.promise });
    const store = createVaultStore(adapter);
    const a = store.refresh();
    const b = store.refresh();
    const c = store.refresh(["notes", "tags"]);
    gate.resolve([note("a.md")]);
    await Promise.all([a, b, c]);
    for (const name of VAULT_COLLECTIONS) expect(calls[name]).toBe(1);
    expect(store.snapshot().notes.data).toHaveLength(1);
  });

  test("same-tick invalidations merge; a later invalidation refetches", async () => {
    const { adapter, calls } = fakeAdapter();
    const store = createVaultStore(adapter);
    await Promise.all([store.invalidate(["notes"]), store.invalidate(["notes"])]);
    expect(calls.notes).toBe(1);
    await store.invalidate(["notes"]);
    expect(calls.notes).toBe(2);
  });
});

describe("generation guard", () => {
  test("invalidate supersedes an in-flight fetch; the stale response cannot overwrite", async () => {
    const first = deferred<VaultData["notes"]>();
    const second = deferred<VaultData["notes"]>();
    const signals: AbortSignal[] = [];
    let call = 0;
    const { adapter } = fakeAdapter({
      notes: (signal) => {
        signals.push(signal);
        call += 1;
        return call === 1 ? first.promise : second.promise;
      },
    });
    const store = createVaultStore(adapter);
    const stale = store.refresh(["notes"]);
    await tick(); // leave the coalescing epoch: invalidate must force
    const fresh = store.invalidate(["notes"]);
    expect(signals[0].aborted).toBe(true);
    second.resolve([note("new.md")]);
    await fresh;
    // Adapter ignored the abort and answers late with old data.
    first.resolve([note("old.md")]);
    await stale;
    expect(store.snapshot().notes.data.map((n) => n.path)).toEqual(["new.md"]);
    expect(store.snapshot().notes.error).toBeNull();
  });

  test("a stale rejection does not set error or offline", async () => {
    const first = deferred<VaultData["notes"]>();
    let call = 0;
    const { adapter } = fakeAdapter({
      notes: () => {
        call += 1;
        return call === 1 ? first.promise : Promise.resolve([note("new.md")]);
      },
    });
    const store = createVaultStore(adapter);
    const stale = store.refresh(["notes"]);
    await tick();
    await store.invalidate(["notes"]);
    first.reject(new TypeError("fetch failed"));
    await stale;
    expect(store.snapshot().notes.error).toBeNull();
    expect(store.snapshot().offline).toBe(false);
  });
});

describe("scoped invalidation", () => {
  test("invalidate only refetches the named collections", async () => {
    const { adapter, calls } = fakeAdapter();
    const store = createVaultStore(adapter);
    await store.refresh();
    for (const name of VAULT_COLLECTIONS) calls[name] = 0;
    await store.invalidate(["tags", "notes"]);
    expect(calls.tags).toBe(1);
    expect(calls.notes).toBe(1);
    for (const name of VAULT_COLLECTIONS) {
      if (name !== "tags" && name !== "notes") expect(calls[name]).toBe(0);
    }
  });

  test("favorite toggle path: invalidating notes is not a full refresh", async () => {
    let favorite = false;
    const { adapter, calls } = fakeAdapter({
      notes: async () => [{ ...note("a.md"), favorite }],
    });
    const store = createVaultStore(adapter);
    await store.refresh();
    for (const name of VAULT_COLLECTIONS) calls[name] = 0;
    favorite = true; // favoriteNote mutation landed; caller invalidates notes only
    await store.invalidate(["notes"]);
    expect(store.snapshot().notes.data[0].favorite).toBe(true);
    const total = VAULT_COLLECTIONS.reduce((sum, name) => sum + calls[name], 0);
    expect(total).toBe(1);
  });
});

describe("snapshot subscription", () => {
  test("snapshot identity is stable until a settle publishes a new one", async () => {
    const { adapter } = fakeAdapter();
    const store = createVaultStore(adapter);
    const before = store.snapshot();
    expect(store.snapshot()).toBe(before);
    let notified = 0;
    const unsubscribe = store.subscribe(() => {
      notified += 1;
    });
    await store.refresh(["notes"]);
    expect(notified).toBeGreaterThan(0);
    expect(store.snapshot()).not.toBe(before);
    unsubscribe();
    const settled = notified;
    await store.invalidate(["notes"]);
    expect(notified).toBe(settled);
  });
});
