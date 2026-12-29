// Wikilink target resolution, shared by every click surface.
//
// One resolver for the resolved/unresolved styling, the click
// navigation, and the note-embed preview: these used to each match
// targets their own way, so a completion-inserted full-path target
// for an ambiguous stem (`[[folder/笔记]]`) rendered as resolved
// but the click found no note and created a duplicate (or, for an
// embed, opened the raw asset URL). Matching is case-insensitive
// over path-without-.md, filename stem, title, and frontmatter
// aliases, in that priority order; a trailing `.md` and a leading
// `./` or `/` on the target are tolerated.

export type WikiNoteRef = {
  path: string;
  title: string;
  aliases?: string[];
};

export type WikiAttachmentRef = { path: string };

/** Canonical comparison form of a wikilink target. */
export function normalizeWikiTarget(target: string): string {
  return target
    .trim()
    .replace(/^(?:\.\/|\/)+/, "")
    .replace(/\.md$/i, "")
    .toLowerCase();
}

function noteStem(path: string): string {
  return (path.split("/").pop() ?? "").replace(/\.md$/i, "");
}

/** Every normalised key a note answers to (for resolved styling). */
export function wikiNoteKeys(note: WikiNoteRef): string[] {
  return [
    normalizeWikiTarget(note.path),
    noteStem(note.path).toLowerCase(),
    note.title.trim().toLowerCase(),
    ...(note.aliases ?? []).map((alias) => alias.trim().toLowerCase()),
  ].filter(Boolean);
}

/**
 * The note a wikilink target points at, or null. Path matches win
 * over stem, stem over title, title over alias, so an explicit
 * `[[folder/笔记]]` disambiguates same-stem notes and a bare
 * `[[笔记]]` prefers the file actually named that.
 */
export function findWikiNote<T extends WikiNoteRef>(
  notes: readonly T[],
  target: string,
): T | null {
  const wanted = normalizeWikiTarget(target);
  if (!wanted) return null;
  const tiers: ((note: T) => boolean)[] = [
    (note) => normalizeWikiTarget(note.path) === wanted,
    (note) => noteStem(note.path).toLowerCase() === wanted,
    (note) => note.title.trim().toLowerCase() === wanted,
    (note) =>
      (note.aliases ?? []).some((alias) => alias.trim().toLowerCase() === wanted),
  ];
  for (const tier of tiers) {
    const hit = notes.find(tier);
    if (hit) return hit;
  }
  return null;
}

/** The attachment a target points at (full path, then basename). */
export function findWikiAttachment<T extends WikiAttachmentRef>(
  attachments: readonly T[],
  target: string,
): T | null {
  const wanted = target.trim().replace(/^(?:\.\/|\/)+/, "").toLowerCase();
  if (!wanted) return null;
  return (
    attachments.find((item) => item.path.toLowerCase() === wanted) ??
    attachments.find(
      (item) => (item.path.split("/").pop() ?? "").toLowerCase() === wanted,
    ) ??
    null
  );
}

/**
 * Whether a target names a file rather than a note: a non-.md
 * extension with a letter in it (`paper.pdf`, `img.png`). A purely
 * numeric suffix (`2024.01`) stays a note title.
 */
export function isAttachmentLikeTarget(target: string): boolean {
  const trimmed = target.trim();
  return /\.[a-z][a-z0-9]{0,7}$/i.test(trimmed) && !/\.md$/i.test(trimmed);
}

export type WikiClickAction =
  | { kind: "note"; path: string }
  | { kind: "asset"; path: string }
  | { kind: "missing-note"; title: string }
  | { kind: "missing-asset"; target: string };

/**
 * What clicking a wikilink / note embed does. An unresolved
 * note-like target is reported as missing so the caller can ask
 * before creating it (never create silently on click); an
 * unresolved file-like target only reports the missing attachment
 * instead of creating a note named `x.pdf` or opening a dead
 * asset URL.
 */
export function wikiClickAction(input: {
  notes: readonly WikiNoteRef[];
  attachments: readonly WikiAttachmentRef[];
  target: string;
}): WikiClickAction {
  const target = input.target.trim();
  const note = findWikiNote(input.notes, target);
  if (note) return { kind: "note", path: note.path };
  const asset = findWikiAttachment(input.attachments, target);
  if (asset) return { kind: "asset", path: asset.path };
  if (isAttachmentLikeTarget(target)) return { kind: "missing-asset", target };
  return { kind: "missing-note", title: target.replace(/\.md$/i, "") };
}

/**
 * Draft for the create-missing-note prompt: a path-like target
 * (`[[folder/note]]`) preselects that folder with the basename as
 * the title; a bare title falls back to the caller's default folder
 * (vault root or the current note's folder, per preference).
 */
export function missingNoteDraft(
  title: string,
  fallbackFolder: string,
): { title: string; defaultFolder: string } {
  const clean = title.trim().replace(/^(?:\.\/|\/)+/, "");
  const slash = clean.lastIndexOf("/");
  if (slash > 0 && slash < clean.length - 1) {
    return {
      title: clean.slice(slash + 1),
      defaultFolder: clean.slice(0, slash),
    };
  }
  return { title: clean, defaultFolder: fallbackFolder };
}
