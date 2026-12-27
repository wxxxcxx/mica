// Obsidian-style asset target resolution for embeds.
//
// Obsidian writes `![[pic.png]]` with a bare filename and resolves it
// anywhere in the vault; migrated notes therefore break if the embed
// is served as a literal vault-root path. Resolution order mirrors
// Obsidian's "shortest path" behaviour, with the note's own folder
// winning ties:
//   1. exact vault path, or the target relative to the note folder
//   2. a vault path ending in `/<target>` (partial path embeds)
//   3. a vault file with the same basename (bare filename embeds)
// Among same-basename candidates the nearest directory wins (same
// folder first, then longest shared directory prefix, then shallowest,
// then lexical for determinism). The Markdown on disk is never
// rewritten; this only decides which file is displayed/downloaded.
//
// The frontend only knows the managed attachments list (the
// attachments directory), so `resolveAssetPath` covers that subset
// (file-card metadata, exact-path fast path). The asset endpoint
// performs the same ranking over the whole vault when the frontend
// passes `?from=<note path>` (see read_asset_bytes_near in mica-core),
// which is what makes images outside the attachments directory work.

/** Decode a percent-encoded target once; leave malformed input as-is. */
export function decodeAssetTarget(target: string): string {
  const trimmed = target.trim();
  try {
    return decodeURIComponent(trimmed);
  } catch {
    return trimmed;
  }
}

/**
 * Normalise an embed target against the note folder: `./pic.png` and
 * `../Assets/pic.png` become vault-relative paths. A target that
 * would escape the vault, or has no dot segments, is returned
 * unchanged (the backend rejects traversal).
 */
export function normalizeAssetTarget(target: string, notePath: string): string {
  const decoded = decodeAssetTarget(target).replace(/\\/g, "/");
  if (!/(^|\/)\.\.?(?=\/|$)/.test(decoded)) return decoded.replace(/^\/+/, "");
  const noteDir = notePath.split("/").slice(0, -1);
  const parts = [...noteDir];
  for (const segment of decoded.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (parts.length === 0) return decoded;
      parts.pop();
    } else {
      parts.push(segment);
    }
  }
  return parts.join("/");
}

function dirOf(path: string): string[] {
  return path.split("/").slice(0, -1);
}

function baseOf(path: string): string {
  return path.split("/").pop() ?? path;
}

/**
 * Rank a candidate for a bare/partial target: lower is nearer.
 * Same folder as the note beats everything; then longest shared
 * directory prefix; then shallowest path; then lexical order.
 */
export function assetCandidateRank(
  candidate: string,
  notePath: string,
): [number, number, number, string] {
  const noteDir = dirOf(notePath);
  const candidateDir = dirOf(candidate);
  const sameDir =
    candidateDir.length === noteDir.length &&
    candidateDir.every((segment, index) => segment === noteDir[index]);
  let shared = 0;
  while (
    shared < noteDir.length &&
    shared < candidateDir.length &&
    noteDir[shared] === candidateDir[shared]
  ) {
    shared += 1;
  }
  return [sameDir ? 0 : 1, -shared, candidateDir.length, candidate];
}

function compareRank(
  left: [number, number, number, string],
  right: [number, number, number, string],
): number {
  for (let i = 0; i < 3; i += 1) {
    if (left[i] !== right[i]) return (left[i] as number) - (right[i] as number);
  }
  return left[3].localeCompare(right[3]);
}

/**
 * Resolve `target` against a known list of vault paths (the managed
 * attachments). Returns the vault-relative path to serve, or null
 * when nothing matches (the caller then lets the backend search the
 * whole vault).
 */
export function resolveAssetPath(
  target: string,
  notePath: string,
  knownPaths: readonly string[],
): string | null {
  const normalized = normalizeAssetTarget(target, notePath);
  if (!normalized || /^[a-z][a-z0-9+.-]*:/i.test(normalized)) return null;
  const byLower = new Map(knownPaths.map((path) => [path.toLowerCase(), path]));
  const exact = byLower.get(normalized.toLowerCase());
  if (exact) return exact;
  const lower = normalized.toLowerCase();
  const suffixMatches = knownPaths.filter((path) =>
    path.toLowerCase().endsWith(`/${lower}`),
  );
  const pool =
    suffixMatches.length > 0
      ? suffixMatches
      : normalized.includes("/")
        ? []
        : knownPaths.filter(
            (path) => baseOf(path).toLowerCase() === lower,
          );
  if (pool.length === 0) return null;
  return [...pool].sort((a, b) =>
    compareRank(assetCandidateRank(a, notePath), assetCandidateRank(b, notePath)),
  )[0];
}
