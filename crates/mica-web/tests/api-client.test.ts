// Api transport seam: createApiClient(fakeFetch) — request shape,
// AbortSignal plumbing, 401 handler, assetUrl, and the vault adapter
// mapping collections onto endpoints.
import { describe, expect, test } from "bun:test";
import { ApiError, assetUrl, createApiClient, type FetchLike } from "../src/lib/api";
import { apiVaultAdapter, createVaultStore } from "../src/lib/vaultStore";

function recordingFetch(handler: (url: string) => Response) {
  const seen: { url: string; init?: RequestInit }[] = [];
  const fetchFn: FetchLike = async (url, init) => {
    seen.push({ url, init });
    return handler(url);
  };
  return { fetchFn, seen };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("createApiClient", () => {
  test("read methods pass the AbortSignal and same-origin credentials", async () => {
    const { fetchFn, seen } = recordingFetch(() => json([]));
    const client = createApiClient(fetchFn);
    const controller = new AbortController();
    await client.notes(undefined, controller.signal);
    expect(seen[0].url).toBe("/api/notes");
    expect(seen[0].init?.signal).toBe(controller.signal);
    expect(seen[0].init?.credentials).toBe("same-origin");
  });

  test("401 outside /api/auth fires the injected handler; auth routes do not", async () => {
    const { fetchFn } = recordingFetch(() => json({ message: "nope" }, 401));
    let fired = 0;
    const client = createApiClient(fetchFn, () => {
      fired += 1;
    });
    await expect(client.notes()).rejects.toBeInstanceOf(ApiError);
    expect(fired).toBe(1);
    await expect(client.me()).rejects.toBeInstanceOf(ApiError);
    expect(fired).toBe(1);
  });

  test("HTTP errors surface as ApiError with the server message", async () => {
    const { fetchFn } = recordingFetch(() => json({ error: "vault locked" }, 423));
    const client = createApiClient(fetchFn);
    const err = await client.audit().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(423);
    expect((err as ApiError).message).toBe("vault locked");
  });

  test("patchNoteKeepalive sends the pre-serialised payload with keepalive", async () => {
    const { fetchFn, seen } = recordingFetch(() => new Response("", { status: 204 }));
    const client = createApiClient(fetchFn);
    await client.patchNoteKeepalive("dir/a b.md", '{"body":"x"}');
    expect(seen[0].url).toBe("/api/note/dir/a%20b.md");
    expect(seen[0].init?.method).toBe("PATCH");
    expect(seen[0].init?.keepalive).toBe(true);
    expect(seen[0].init?.body).toBe('{"body":"x"}');
  });

  test("dead methods are gone", () => {
    const client = createApiClient(async () => json(null));
    expect("folders" in client).toBe(false);
    expect("tags" in client).toBe(false);
    expect("activity" in client).toBe(false);
  });
});

describe("assetUrl", () => {
  test("encodes segments and appends the from note when given", () => {
    expect(assetUrl("pics/a b.png")).toBe("/api/asset/pics/a%20b.png");
    expect(assetUrl("/pics/x.png", "notes/a b.md")).toBe(
      "/api/asset/pics/x.png?from=notes%2Fa%20b.md",
    );
  });
});

describe("apiVaultAdapter", () => {
  test("maps each collection to its endpoint; one 500 stays partial", async () => {
    const { fetchFn, seen } = recordingFetch((url) =>
      url === "/api/tags/details" ? json({ message: "tags down" }, 500) : json(url === "/api/index" || url === "/api/audit" ? null : []),
    );
    const store = createVaultStore(apiVaultAdapter(createApiClient(fetchFn)));
    await store.refresh();
    expect(seen.map((s) => s.url).sort()).toEqual(
      [
        "/api/attachments",
        "/api/audit",
        "/api/folders/tree",
        "/api/inbox",
        "/api/index",
        "/api/notes",
        "/api/tags/details",
        "/api/templates",
        "/api/trash",
      ].sort(),
    );
    const snap = store.snapshot();
    expect(snap.notes.ready).toBe(true);
    expect(snap.tags.error?.message).toBe("tags down");
    expect(snap.offline).toBe(false);
  });
});
