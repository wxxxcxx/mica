// Vault store: the vault-wide collections behind one deep module.
//
// Before: refreshData fired nine requests with Promise.all — any
// failure discarded every collection and flipped the app offline, a
// favorite toggle refetched the whole vault, overlapping refreshes
// could land out of order, and one `dataReady` boolean gated every
// skeleton. Callers also reached the apiClient singleton directly,
// so none of it was testable.
//
// Interface (the whole surface):
//   snapshot()            per-collection { data, ready, error } + offline
//   subscribe(listener)   for useSyncExternalStore
//   refresh(scope?)       reload collections (default: all), joining
//                         any fetch already in flight for them —
//                         concurrent/overlapping scopes merge into
//                         one request per collection
//   invalidate(scope?)    the data is known stale (a mutation just
//                         landed): start a new generation now,
//                         aborting and discarding any older fetch;
//                         same-tick invalidations still merge
//
// Semantics owned here, not by callers:
// - Partial application: each collection settles on its own
//   (allSettled); one failure keeps the other collections' fresh
//   data and the failed collection's previous data.
// - ready: true once a collection first settles, success or failure,
//   so skeletons end per collection instead of vault-wide.
// - 401: the entry is left untouched (ready stays false before the
//   first login, so post-login skeletons still show); the api layer's
//   unauthorized handler owns the auth flip.
// - offline: transport failure only. Any success proves reachability
//   and clears it; an HTTP error (ApiError) proves the server
//   answered, so a single broken endpoint never reports offline.
import { apiClient, ApiError, type ApiClient } from "./api";
import type {
  AttachmentInfo,
  AuditReport,
  FolderInfo,
  InboxGroup,
  IndexStatus,
  NoteSummary,
  TagMetadata,
  TemplateInfo,
  TrashEntry,
} from "./types";

export type VaultData = {
  notes: NoteSummary[];
  folders: FolderInfo[];
  tags: TagMetadata[];
  attachments: AttachmentInfo[];
  index: IndexStatus | null;
  audit: AuditReport | null;
  inbox: InboxGroup[];
  templates: TemplateInfo[];
  trash: TrashEntry[];
};

export type VaultCollection = keyof VaultData;

export const VAULT_COLLECTIONS = [
  "notes",
  "folders",
  "tags",
  "attachments",
  "index",
  "audit",
  "inbox",
  "templates",
  "trash",
] as const satisfies readonly VaultCollection[];

export type VaultEntry<T> = {
  data: T;
  /** True once the collection first settled (success or failure). */
  ready: boolean;
  /** Last failure, cleared by the next success. Data is retained. */
  error: Error | null;
};

export type VaultSnapshot = {
  [K in VaultCollection]: VaultEntry<VaultData[K]>;
} & { offline: boolean };

/** Adapter seam: one loader per collection. Tests inject fakes;
 *  production uses the api client (see apiVaultAdapter). */
export type VaultAdapter = {
  [K in VaultCollection]: (signal: AbortSignal) => Promise<VaultData[K]>;
};

export function apiVaultAdapter(client: ApiClient = apiClient): VaultAdapter {
  return {
    notes: (signal) => client.notes(undefined, signal),
    folders: (signal) => client.folderTree(signal),
    tags: (signal) => client.tagDetails(signal),
    attachments: (signal) => client.attachments(signal),
    index: (signal) => client.indexStatus(signal),
    audit: (signal) => client.audit(signal),
    inbox: (signal) => client.inbox(false, signal),
    templates: (signal) => client.templates(signal),
    trash: (signal) => client.trash(signal),
  };
}

export type VaultStore = {
  snapshot: () => VaultSnapshot;
  subscribe: (listener: () => void) => () => void;
  refresh: (scope?: readonly VaultCollection[]) => Promise<void>;
  invalidate: (scope?: readonly VaultCollection[]) => Promise<void>;
};

type Outcome = "success" | "http-error" | "transport-error" | "unauthorized" | "stale";

type InFlight = {
  generation: number;
  /** Microtask epoch the fetch started in; same-epoch invalidations merge. */
  epoch: number;
  controller: AbortController;
  promise: Promise<Outcome>;
};

const initialData: VaultData = {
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

export function createVaultStore(adapter: VaultAdapter = apiVaultAdapter()): VaultStore {
  const entries = {} as { [K in VaultCollection]: VaultEntry<VaultData[K]> };
  for (const name of VAULT_COLLECTIONS) {
    entries[name] = { data: initialData[name], ready: false, error: null } as never;
  }
  let offline = false;
  let current: VaultSnapshot = { ...entries, offline };
  const listeners = new Set<() => void>();
  const inFlight = new Map<VaultCollection, InFlight>();
  const generations = new Map<VaultCollection, number>();

  // Same-tick coalescing epoch for invalidate(): fetches started in
  // the current microtask epoch are known to postdate any mutation
  // the caller just awaited, so joining them is safe.
  let epoch = 0;
  let epochAdvanceQueued = false;
  function currentEpoch(): number {
    if (!epochAdvanceQueued) {
      epochAdvanceQueued = true;
      queueMicrotask(() => {
        epoch += 1;
        epochAdvanceQueued = false;
      });
    }
    return epoch;
  }

  function publish() {
    current = { ...entries, offline };
    for (const listener of listeners) listener();
  }

  function startFetch(name: VaultCollection): Promise<Outcome> {
    const generation = (generations.get(name) ?? 0) + 1;
    generations.set(name, generation);
    const controller = new AbortController();
    const promise = (async (): Promise<Outcome> => {
      try {
        const data = await adapter[name](controller.signal);
        if (generations.get(name) !== generation) return "stale";
        entries[name] = { data, ready: true, error: null } as never;
        publish();
        return "success";
      } catch (err) {
        if (generations.get(name) !== generation) return "stale";
        if (err instanceof ApiError && err.status === 401) return "unauthorized";
        const error = err instanceof Error ? err : new Error(String(err));
        entries[name] = { data: entries[name].data, ready: true, error } as never;
        publish();
        return err instanceof ApiError ? "http-error" : "transport-error";
      } finally {
        if (inFlight.get(name)?.generation === generation) inFlight.delete(name);
      }
    })();
    inFlight.set(name, { generation, epoch: currentEpoch(), controller, promise });
    return promise;
  }

  async function run(scope: readonly VaultCollection[] | undefined, force: boolean) {
    const names = scope ?? VAULT_COLLECTIONS;
    const outcomes = await Promise.all(
      names.map((name) => {
        const existing = inFlight.get(name);
        if (existing && (!force || existing.epoch === currentEpoch())) {
          return existing.promise;
        }
        existing?.controller.abort();
        return startFetch(name);
      }),
    );
    // Offline is a property of the batch: any success (or any HTTP
    // answer) proves the server is reachable; only a batch with no
    // answer at all — every outcome a transport failure, 401, or a
    // superseded fetch — can report offline, and only when a
    // transport failure actually happened.
    if (outcomes.includes("success") || outcomes.includes("http-error")) {
      if (offline) {
        offline = false;
        publish();
      }
    } else if (outcomes.includes("transport-error")) {
      if (!offline) {
        offline = true;
        publish();
      }
    }
  }

  return {
    snapshot: () => current,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh: (scope) => run(scope, false),
    invalidate: (scope) => run(scope, true),
  };
}
