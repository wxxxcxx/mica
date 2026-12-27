// Trailing-edge debounce with a max wait, for coalescing whole-note
// Markdown serialisation while typing. `flush` runs a pending call
// immediately (blur / unmount / pagehide) so no edit is ever held
// back past the point where the editor goes away; `cancel` drops it
// (an external reload replaced the document meanwhile).

export type Debounced = {
  schedule: () => void;
  flush: () => void;
  cancel: () => void;
  pending: () => boolean;
};

export function createDebounced(
  run: () => void,
  delayMs: number,
  maxWaitMs: number,
  timers: {
    setTimeout: (fn: () => void, ms: number) => number;
    clearTimeout: (id: number) => void;
    now: () => number;
  } = {
    setTimeout: (fn, ms) => window.setTimeout(fn, ms),
    clearTimeout: (id) => window.clearTimeout(id),
    now: () => Date.now(),
  },
): Debounced {
  let timer: number | null = null;
  let firstPendingAt: number | null = null;

  const clear = () => {
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
    firstPendingAt = null;
  };

  return {
    schedule() {
      const now = timers.now();
      if (firstPendingAt === null) firstPendingAt = now;
      if (timer !== null) timers.clearTimeout(timer);
      const waited = now - firstPendingAt;
      const delay = Math.max(0, Math.min(delayMs, maxWaitMs - waited));
      timer = timers.setTimeout(() => {
        clear();
        run();
      }, delay);
    },
    flush() {
      if (timer === null) return;
      clear();
      run();
    },
    cancel: clear,
    pending: () => timer !== null,
  };
}
