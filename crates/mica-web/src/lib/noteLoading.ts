import type { NoteSummary } from "./types";

// Progressive note loading: the vault-wide note list already carries
// every metadata field the editor head renders (title, icon, cover,
// tags, aliases, created/updated — see NoteSummaryDto), while the
// note detail request additionally carries the body. Switching notes
// therefore renders the head from the cached summary immediately and
// only the body waits for the detail request.

/** Cached summary for the note the URL names, if the list has loaded. */
export function findNoteSummary(
  notes: readonly NoteSummary[],
  targetPath: string,
): NoteSummary | null {
  return notes.find((item) => item.path === targetPath) ?? null;
}

/**
 * Head title before any data arrives (cold deep link): the file stem,
 * which is also the title fallback for notes without frontmatter.
 */
export function noteTitleFromPath(path: string): string {
  const name = path.split("/").pop() ?? path;
  return name.replace(/\.md$/i, "");
}

/**
 * True while the editor route names a note whose detail has not
 * landed yet. A loaded note for a different path counts as pending
 * even in the frame before the fetch effect flips `noteLoading`, so
 * the previous note never flashes under the new URL; a settled
 * failure (detail cleared, not loading) is not pending and keeps the
 * empty state.
 */
export function isNotePending({
  targetPath,
  loadedPath,
  noteLoading,
}: {
  targetPath: string;
  loadedPath: string | null;
  noteLoading: boolean;
}): boolean {
  if (!targetPath || loadedPath === targetPath) return false;
  return noteLoading || loadedPath !== null;
}
