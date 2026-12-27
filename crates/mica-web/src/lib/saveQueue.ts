// Pure save-decision logic for EditorView's autosave (PATCH +
// expected_hash CAS). Kept free of React/fetch so the queueing,
// dirty/payload computation, and page-unload planning can be unit
// tested directly (tests/save-queue.test.ts).

/** Editable note fields as held by the editor UI. */
export type SaveFields = {
  /** Whole-file source text while source mode is active; when set it
   *  is the only thing saved (frontmatter included), and the field
   *  editors are disabled so the two never fight. */
  sourceText?: string | null;
  title: string;
  icon: string;
  cover: string;
  tags: string[];
  aliases: string[];
  body: string;
};

/** Last server-confirmed fields plus the content hash for CAS.
 *  `prefix` is the verbatim frontmatter block, so the baseline whole
 *  file is `prefix + body`. */
export type SaveBaseline = SaveFields & { hash: string; prefix?: string };

export type SavePayload = {
  frontmatter?: Record<string, unknown>;
  body?: string;
  content?: string;
  expected_hash?: string;
};

/**
 * Browsers cap the total keepalive fetch body at ~64KB; stay under it
 * with headroom. Payloads above this cannot be guaranteed to land on
 * pagehide, so unload must prompt instead of silently dropping them.
 */
export const KEEPALIVE_LIMIT_BYTES = 60000;

export function payloadBytes(json: string): number {
  return new TextEncoder().encode(json).length;
}

function sameList(a: string[], b: string[]): boolean {
  // Order-insensitive: the PATCH only carries add/remove diffs, so a
  // pure reorder has no payload and must not count as dirty (it would
  // block flush/navigation forever with nothing to save).
  if (a.length !== b.length) return false;
  const counts = new Map<string, number>();
  for (const item of a) counts.set(item, (counts.get(item) ?? 0) + 1);
  for (const item of b) {
    const count = counts.get(item);
    if (!count) return false;
    counts.set(item, count - 1);
  }
  return true;
}

/**
 * Whether the editor fields differ from the last saved baseline.
 * A cleared title counts as dirty when the baseline had one: clearing
 * must persist (frontmatter title ""), not silently revert on reload.
 */
export function isDirty(current: SaveFields, baseline: SaveBaseline): boolean {
  if (current.sourceText != null) {
    return current.sourceText !== (baseline.prefix ?? "") + baseline.body;
  }
  return (
    current.title.trim() !== baseline.title ||
    current.icon.trim() !== baseline.icon ||
    current.cover.trim() !== baseline.cover ||
    !sameList(current.tags, baseline.tags) ||
    !sameList(current.aliases, baseline.aliases) ||
    current.body !== baseline.body
  );
}

/**
 * Build the PATCH payload for `current` against `baseline`, or null
 * when nothing changed. Unless `overwrite` is set, the baseline hash
 * rides along as expected_hash so a concurrent external edit 409s
 * instead of being clobbered.
 */
export function buildSavePayload(
  current: SaveFields,
  baseline: SaveBaseline,
  overwrite: boolean,
): SavePayload | null {
  if (current.sourceText != null) {
    if (current.sourceText === (baseline.prefix ?? "") + baseline.body) return null;
    const whole: SavePayload = { content: current.sourceText };
    if (!overwrite && baseline.hash) whole.expected_hash = baseline.hash;
    return whole;
  }
  const frontmatter: Record<string, unknown> = {};
  // Includes the cleared-title case: "" is sent so the backend drops
  // the stored title (parse then falls back to H1 / filename stem).
  if (current.title.trim() !== baseline.title) frontmatter.title = current.title.trim();
  const addedTags = current.tags.filter((tag) => !baseline.tags.includes(tag));
  const removedTags = baseline.tags.filter((tag) => !current.tags.includes(tag));
  if (addedTags.length) frontmatter.add_tags = addedTags;
  if (removedTags.length) frontmatter.remove_tags = removedTags;
  const addedAliases = current.aliases.filter((alias) => !baseline.aliases.includes(alias));
  const removedAliases = baseline.aliases.filter((alias) => !current.aliases.includes(alias));
  if (addedAliases.length) frontmatter.add_aliases = addedAliases;
  if (removedAliases.length) frontmatter.remove_aliases = removedAliases;
  if (current.cover.trim() !== baseline.cover) {
    frontmatter.cover = current.cover.trim() ? current.cover.trim() : null;
  }
  if (current.icon.trim() !== baseline.icon) {
    frontmatter.icon = current.icon.trim() ? current.icon.trim() : null;
  }
  const payload: SavePayload = {};
  if (Object.keys(frontmatter).length > 0) payload.frontmatter = frontmatter;
  if (current.body !== baseline.body) payload.body = current.body;
  if (!overwrite && baseline.hash) payload.expected_hash = baseline.hash;
  if (!payload.frontmatter && payload.body === undefined) return null;
  return payload;
}

export type UnloadPlan =
  /** Nothing unsaved, or the exact payload is already in flight keepalive. */
  | { action: "none" }
  /** Send this payload with keepalive on pagehide. */
  | { action: "send"; json: string }
  /**
   * The last edits cannot be guaranteed to land if the page goes away
   * now; beforeunload must prompt so the user can stay and let the
   * serialized queue finish instead of losing them silently.
   */
  | { action: "blocked"; reason: "conflict" | "too-large" | "in-flight" };

/**
 * Decide what page unload may do with unsaved edits.
 *
 * - Conflict unresolved: never send (CAS would 409 or, worse, an
 *   overwrite would clobber the external edit); prompt.
 * - Payload over the keepalive quota: cannot send; prompt.
 * - A different payload is already in flight: the newer edits share
 *   its expected_hash, so a keepalive copy races it — whichever lands
 *   second 409s and the newer edits may lose. Prompt so staying lets
 *   the queue serialize (in-flight lands, baseline hash advances, the
 *   newer payload then saves against the fresh hash). If the user
 *   leaves anyway we still send the keepalive copy: it can only win
 *   or 409, never corrupt, so it weakly dominates not sending.
 * - Otherwise send the latest payload keepalive.
 */
export function planUnloadSave(input: {
  dirty: boolean;
  conflict: boolean;
  payloadJson: string | null;
  inFlightJson: string | null;
}): UnloadPlan {
  if (!input.dirty || input.payloadJson === null) return { action: "none" };
  if (input.conflict) return { action: "blocked", reason: "conflict" };
  if (input.inFlightJson !== null && input.inFlightJson === input.payloadJson) {
    // Identical payload already in flight; it is keepalive whenever it
    // fits the quota. If it does not fit, closing now can kill it.
    return payloadBytes(input.payloadJson) <= KEEPALIVE_LIMIT_BYTES
      ? { action: "none" }
      : { action: "blocked", reason: "too-large" };
  }
  if (payloadBytes(input.payloadJson) > KEEPALIVE_LIMIT_BYTES) {
    return { action: "blocked", reason: "too-large" };
  }
  if (input.inFlightJson !== null) return { action: "blocked", reason: "in-flight" };
  return { action: "send", json: input.payloadJson };
}

/**
 * Serialized save queue: at most one save in flight; requests made
 * while one runs coalesce into a single follow-up that re-reads the
 * latest fields (so its payload is built against the baseline hash
 * the in-flight save just advanced). An overwrite request is sticky
 * across coalescing. Stops on the first failure — retry/conflict
 * handling belongs to the caller, not a hot loop here.
 */
export class SaveQueue {
  private running: Promise<boolean> | null = null;
  private pending = false;
  private pendingOverwrite = false;

  constructor(
    private execute: (overwrite: boolean) => Promise<boolean>,
    private hasUnsaved: () => boolean,
  ) {}

  get isRunning(): boolean {
    return this.running !== null;
  }

  request(overwrite = false): Promise<boolean> {
    if (this.running) {
      this.pending = true;
      if (overwrite) this.pendingOverwrite = true;
      return this.running;
    }
    const promise = (async () => {
      let ok = await this.execute(overwrite);
      while (ok && this.pending && this.hasUnsaved()) {
        const nextOverwrite = this.pendingOverwrite;
        this.pending = false;
        this.pendingOverwrite = false;
        ok = await this.execute(nextOverwrite);
      }
      this.pending = false;
      this.pendingOverwrite = false;
      return ok;
    })().finally(() => {
      if (this.running === promise) this.running = null;
    });
    this.running = promise;
    return promise;
  }

  /** Resolves with the in-flight run's result, or true when idle. */
  whenIdle(): Promise<boolean> {
    return this.running ?? Promise.resolve(true);
  }
}
