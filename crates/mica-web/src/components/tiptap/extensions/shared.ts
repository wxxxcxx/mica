// Wiki target helpers shared by WikiLink / WikiEmbed / Markdown images:
// [[target#heading|alias]] split/join. (Asset URL resolution is a host
// capability: EditorHost.vault.resolveAssetUrl.)

export const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i;

export function splitWikiInner(inner: string) {
  const parts = inner.split(/\\?\|/).map((part) => part.trim());
  const [targetPart, ...aliasParts] = parts;
  const hash = targetPart.indexOf("#");
  return {
    target: (hash === -1 ? targetPart : targetPart.slice(0, hash)).trim(),
    heading: hash === -1 ? null : targetPart.slice(hash + 1).trim() || null,
    aliasParts,
  };
}

export function joinWiki({
  target,
  heading,
  aliasParts,
}: {
  target: string;
  heading: string | null;
  aliasParts: string[];
}) {
  // Canonical form: `[[ 笔记 | 别名 ]]` and attrs built from a text
  // selection with edge spaces both serialise trimmed, so the next
  // parse reproduces the file byte-for-byte instead of drifting.
  // Empty alias parts are kept only when a later part is non-empty
  // or the caller uses a trailing empty part as the explicit
  // numeric-caption terminator (see parseWikiEmbedAlias).
  const cleanTarget = target.trim();
  const cleanHeading = heading?.trim() ? heading.trim() : null;
  const parts = aliasParts.map((part) => part.trim());
  while (parts.length > 1 && parts[parts.length - 1] === "" && parts[parts.length - 2] === "") {
    parts.pop();
  }
  const head = cleanHeading ? `${cleanTarget}#${cleanHeading}` : cleanTarget;
  return parts.length && !(parts.length === 1 && parts[0] === "")
    ? `${head}|${parts.join("|")}`
    : head;
}
