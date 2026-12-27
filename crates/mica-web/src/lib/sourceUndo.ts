// Undo/redo for discrete inserts in source mode (symbol bar, completion).
//
// The textarea's native undo stack cannot see programmatic value changes,
// so discrete inserts record before/after snapshots here. An entry is
// only applicable while the document still equals its `after` (undo) or
// `before` (redo) snapshot: if the user typed after the insert, Ctrl+Z
// must undo that typing natively first, not jump over it to the
// pre-insert snapshot.
export type SourceUndoEntry = {
  before: string;
  after: string;
  caretBefore: number;
  caretAfter: number;
};

export type SourceUndoStacks = {
  undo: SourceUndoEntry[];
  redo: SourceUndoEntry[];
};

const MAX_ENTRIES = 100;

export function pushSourceUndo(stacks: SourceUndoStacks, entry: SourceUndoEntry): void {
  if (entry.before === entry.after) return;
  const top = stacks.undo[stacks.undo.length - 1];
  if (top && top.before === entry.before && top.after === entry.after) return;
  stacks.undo.push(entry);
  if (stacks.undo.length > MAX_ENTRIES) stacks.undo.shift();
  stacks.redo = [];
}

/** The entry Ctrl+Z may apply right now, or null to leave it native. */
export function applicableSourceUndo(
  stacks: SourceUndoStacks,
  current: string,
): SourceUndoEntry | null {
  const top = stacks.undo[stacks.undo.length - 1];
  return top && top.after === current ? top : null;
}

export function applicableSourceRedo(
  stacks: SourceUndoStacks,
  current: string,
): SourceUndoEntry | null {
  const top = stacks.redo[stacks.redo.length - 1];
  return top && top.before === current ? top : null;
}

export function applySourceUndo(
  stacks: SourceUndoStacks,
  current: string,
): { value: string; caret: number } | null {
  const entry = applicableSourceUndo(stacks, current);
  if (!entry) return null;
  stacks.undo.pop();
  stacks.redo.push(entry);
  return { value: entry.before, caret: entry.caretBefore };
}

export function applySourceRedo(
  stacks: SourceUndoStacks,
  current: string,
): { value: string; caret: number } | null {
  const entry = applicableSourceRedo(stacks, current);
  if (!entry) return null;
  stacks.redo.pop();
  stacks.undo.push(entry);
  return { value: entry.after, caret: entry.caretAfter };
}
