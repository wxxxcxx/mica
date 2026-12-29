// Wiki target helpers shared by WikiLink / WikiEmbed / Markdown images:
// [[target|alias]] split/join. Heading links (`[[target#heading]]`) are
// not supported. (Asset URL resolution is a host capability:
// EditorHost.vault.resolveAssetUrl.)

export const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i;

export function splitWikiInner(inner: string) {
  const parts = inner.split(/\\?\|/).map((part) => part.trim());
  const [targetPart, ...aliasParts] = parts;
  return { target: targetPart.trim(), aliasParts };
}

export function joinWiki({
  target,
  aliasParts,
}: {
  target: string;
  aliasParts: string[];
}) {
  // Canonical form: `[[ 笔记 | 别名 ]]` and attrs built from a text
  // selection with edge spaces both serialise trimmed, so the next
  // parse reproduces the file byte-for-byte instead of drifting.
  // Empty alias parts are kept only when a later part is non-empty
  // or the caller uses a trailing empty part as the explicit
  // numeric-caption terminator (see parseWikiEmbedAlias).
  const cleanTarget = target.trim();
  const parts = aliasParts.map((part) => part.trim());
  while (parts.length > 1 && parts[parts.length - 1] === "" && parts[parts.length - 2] === "") {
    parts.pop();
  }
  return parts.length && !(parts.length === 1 && parts[0] === "")
    ? `${cleanTarget}|${parts.join("|")}`
    : cleanTarget;
}

// Markdown destination escaping shared by Link and Image renderers.
export function angleDest(dest: string): string {
  return /[\s()]/.test(dest) ? `<${dest.replace(/>/g, "%3E")}>` : dest;
}
