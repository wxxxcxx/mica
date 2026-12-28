// Wiki target helpers shared by WikiLink / WikiEmbed / Markdown images:
// asset URL resolution and [[target#heading|alias]] split/join.
import type { EditorCtx } from "./ctx";
import { encodePath } from "@/lib/api";
import { normalizeAssetTarget, resolveAssetPath } from "@/lib/assetResolve";
import { isRemoteUrl } from "@/lib/blockTools";

export const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i;

/**
 * URL to display/download an embed target. With editor context, a
 * bare filename (`![[pic.png]]`, Obsidian style) or partial path is
 * resolved against the known attachments first; when that misses
 * (the file may live outside the attachments directory), the note
 * path rides along as `?from=` so the backend can rank same-basename
 * candidates across the whole vault, nearest directory first. The
 * Markdown target itself is never rewritten.
 */
export function assetUrl(target: string, ctx?: EditorCtx): string {
  if (isRemoteUrl(target)) return target;
  if (!ctx) return `/api/asset/${encodePath(target)}`;
  const normalized = normalizeAssetTarget(target, ctx.notePath);
  const resolved = resolveAssetPath(
    normalized,
    ctx.notePath,
    ctx.attachments.map((attachment) => attachment.path),
  );
  if (resolved) return `/api/asset/${encodePath(resolved)}`;
  return `/api/asset/${encodePath(normalized)}?from=${encodeURIComponent(ctx.notePath)}`;
}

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
