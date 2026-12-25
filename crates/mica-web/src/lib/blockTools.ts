// Pure Markdown transforms for block-specific tools (batch 3).
//
// Architecture: the generic block template (handle / menu / selection /
// source toggle / size-stable chrome) belongs to batch 1. Blocks here
// only implement their specific tools on top of that template; every
// transform below is a deterministic rewrite of the block's Markdown
// source, so the file stays the single source of truth. Lossy items
// follow docs/design/notion-block-editor-replication.md sections 9-11:
// code caption is an italic paragraph under the block, image width is
// the Obsidian `![[img|400]]` convention, image caption borrows alt
// text, code wrap is a localStorage view preference.

export const CODE_WRAP_STORAGE_KEY = "mica:code-wrap";

export function loadCodeWrap(): boolean {
  try {
    return localStorage.getItem(CODE_WRAP_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveCodeWrap(wrap: boolean): void {
  try {
    localStorage.setItem(CODE_WRAP_STORAGE_KEY, wrap ? "1" : "0");
  } catch {
    // View preference only; storage failure must not break editing.
  }
}

/** Language ids offered by the code block language picker. */
export const CODE_LANGUAGES: string[] = [
  "text", "bash", "c", "cpp", "csharp", "css", "diff", "dockerfile", "go",
  "graphql", "html", "java", "javascript", "json", "jsx", "kotlin", "lua",
  "markdown", "mermaid", "perl", "php", "powershell", "python", "r", "ruby",
  "rust", "scala", "shell", "sql", "swift", "toml", "tsx", "typescript",
  "vue", "xml", "yaml",
];

export type FenceInfo = {
  fence: string;
  lang: string;
  /** Info-string remainder after the language (preserved verbatim). */
  infoRest: string;
  code: string;
};

export function parseFence(block: string): FenceInfo | null {
  const lines = block.split("\n");
  const first = lines[0] ?? "";
  const open = first.match(/^(\s*)(`{3,}|~{3,})\s*([^\s`~]*)?(.*)$/);
  if (!open) return null;
  const fence = open[2];
  const lang = (open[3] ?? "").trim();
  const infoRest = (open[4] ?? "").trim();
  let end = lines.length;
  for (let i = lines.length - 1; i > 0; i -= 1) {
    const line = lines[i].trim();
    if (line.startsWith(fence.slice(0, 3)) && /^[`~]+$/.test(line)) {
      end = i;
      break;
    }
  }
  return { fence, lang, infoRest, code: lines.slice(1, end).join("\n") };
}

export function serializeFence(info: FenceInfo): string {
  const head = info.infoRest ? `${info.fence}${info.lang} ${info.infoRest}` : `${info.fence}${info.lang}`;
  return `${head}\n${info.code}\n${info.fence}`;
}

export function setCodeLanguage(block: string, lang: string): string {
  const info = parseFence(block);
  if (!info) return block;
  return serializeFence({ ...info, lang: lang === "text" ? "" : lang });
}

export function setCodeContent(block: string, code: string): string {
  const info = parseFence(block);
  if (!info) return block;
  return serializeFence({ ...info, code: code.replace(/\n+$/, "") });
}

export function isMermaidBlock(block: string): boolean {
  return parseFence(block)?.lang.toLowerCase() === "mermaid";
}

/** A caption is a lone italic paragraph: `*text*` or `_text_`. */
export function parseItalicCaption(block: string | undefined): string | null {
  if (!block) return null;
  const trimmed = block.trim();
  if (trimmed.includes("\n")) return null;
  const match =
    trimmed.match(/^\*((?:\\.|[^*\\])+)\*$/) ?? trimmed.match(/^_((?:\\.|[^_\\])+)_$/);
  return match ? match[1].replace(/\\([*_])/g, "$1").trim() : null;
}

export function serializeCaption(caption: string): string {
  return `*${caption.trim().replace(/\*/g, "\\*")}*`;
}

// ---------------------------------------------------------------- images

export type ImageInfo = {
  form: "wiki" | "md";
  target: string;
  /** Caption borrowed from alt text (lossy, approved). */
  caption: string;
  /** Pixel width from `![[img|400]]` (Obsidian convention, approved). */
  width: number | null;
  title: string;
};

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i;

export function isRemoteUrl(target: string): boolean {
  return /^(https?:|data:image\/)/i.test(target.trim());
}

/**
 * Split a wiki embed alias into caption + width. `400` alone is width;
 * `caption|400` keeps both; anything else is caption.
 */
export function parseWikiImageAlias(alias: string | undefined): { caption: string; width: number | null } {
  if (!alias) return { caption: "", width: null };
  const parts = alias.split("|").map((part) => part.trim());
  const last = parts[parts.length - 1] ?? "";
  if (/^\d{2,4}$/.test(last)) {
    return { caption: parts.slice(0, -1).join("|"), width: Number(last) };
  }
  return { caption: alias.trim(), width: null };
}

/** Parse a block that is exactly one image (wiki embed or Markdown image). */
export function parseImageBlock(block: string): ImageInfo | null {
  const trimmed = block.trim();
  if (trimmed.includes("\n")) return null;
  const wiki = trimmed.match(/^!\[\[([^\]]+)\]\]$/);
  if (wiki) {
    const [targetPart, ...aliasParts] = wiki[1].split("|");
    const target = targetPart.split("#")[0].trim();
    if (!IMAGE_EXT.test(target)) return null;
    const { caption, width } = parseWikiImageAlias(aliasParts.join("|") || undefined);
    return { form: "wiki", target, caption, width, title: "" };
  }
  const md = trimmed.match(/^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)$/);
  if (md) {
    return { form: "md", target: md[2], caption: md[1].trim(), width: null, title: md[3] ?? "" };
  }
  return null;
}

export function serializeImage(info: ImageInfo): string {
  const caption = info.caption.replace(/[|\]]/g, " ").trim();
  // Width only has a Markdown home in the wiki form; a local Markdown
  // image converts to wiki form when a width is set, remote images keep
  // the Markdown form (and therefore cannot carry a width).
  if (info.form === "wiki" || (info.width !== null && !isRemoteUrl(info.target))) {
    const parts = [info.target];
    if (caption) parts.push(caption);
    if (info.width !== null) parts.push(String(Math.round(info.width)));
    return `![[${parts.join("|")}]]`;
  }
  const title = info.title ? ` "${info.title.replace(/"/g, "")}"` : "";
  return `![${info.caption.replace(/[\]]/g, " ")}](${info.target}${title})`;
}

export function setImageWidth(block: string, width: number | null): string {
  const info = parseImageBlock(block);
  if (!info) return block;
  const clamped = width === null ? null : Math.min(2000, Math.max(48, Math.round(width)));
  return serializeImage({ ...info, width: clamped });
}

export function setImageCaption(block: string, caption: string): string {
  const info = parseImageBlock(block);
  if (!info) return block;
  return serializeImage({ ...info, caption: caption.trim() });
}

/** Replace the image target, preserving caption and width where expressible. */
export function replaceImageTarget(block: string, target: string): string {
  const info = parseImageBlock(block);
  if (!info) return block;
  const remote = isRemoteUrl(target);
  return serializeImage({
    ...info,
    target,
    form: remote ? "md" : info.form,
    width: remote ? null : info.width,
  });
}

// --------------------------------------------------------------- callout

export const CALLOUT_TYPES = [
  "note", "info", "tip", "success", "important", "warning", "caution",
  "danger", "quote",
] as const;

export type CalloutType = (typeof CALLOUT_TYPES)[number];

export function calloutTypeOf(block: string): string | null {
  const match = (block.split("\n")[0] ?? "").match(/^>\s*\[!([A-Za-z0-9_-]+)\]/);
  return match ? match[1].toLowerCase() : null;
}

export function setCalloutType(block: string, type: string): string {
  const lines = block.split("\n");
  if (!/^>\s*\[![A-Za-z0-9_-]+\]/.test(lines[0] ?? "")) return block;
  lines[0] = lines[0].replace(/^(\s*>\s*)\[![A-Za-z0-9_-]+\]/, `$1[!${type}]`);
  return lines.join("\n");
}

// ------------------------------------------------------------------ math

export function parseMathBlock(block: string): string | null {
  const trimmed = block.trim();
  if (!trimmed.startsWith("$$")) return null;
  let source = trimmed.slice(2);
  if (source.endsWith("$$")) source = source.slice(0, -2);
  return source.trim();
}

export function serializeMath(tex: string): string {
  return `$$\n${tex.trim()}\n$$`;
}

// ------------------------------------------------------------- link card

export type LinkCardInfo = { title: string; url: string; domain: string };

/** A standalone external link (or bare URL) renders as a link card. */
export function parseLinkCard(block: string): LinkCardInfo | null {
  const trimmed = block.trim();
  if (trimmed.includes("\n")) return null;
  const link = trimmed.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/i);
  const bare = trimmed.match(/^(https?:\/\/[^\s]+)$/i);
  const url = link?.[2] ?? bare?.[1];
  if (!url) return null;
  let domain = "";
  try {
    domain = new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
  const title = (link?.[1] ?? "").trim();
  return { title: title && title !== url ? title : domain, url, domain };
}
