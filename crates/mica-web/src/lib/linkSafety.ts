// Href safety for links created through the editor UI (link dialog,
// selection toolbar). A `javascript:` / `data:` / `vbscript:` href
// typed into those fields must never be written into the note: the
// file is the user's knowledge base and gets rendered by other tools
// (Obsidian, static exports) that may honour the scheme.
//
// Allowed: http(s), mailto, tel, and scheme-less targets (relative
// paths, fragments, queries, protocol-relative URLs). Everything
// with another explicit scheme is rejected, including obfuscated
// forms with embedded whitespace/control characters, which browsers
// strip before interpreting the scheme.

const ALLOWED_SCHEMES = new Set(["http", "https", "mailto", "tel"]);

/** The scheme a browser would see, or null for scheme-less hrefs. */
export function hrefScheme(href: string): string | null {
  // Browsers remove tab/LF/CR anywhere in the URL and trim leading
  // C0 controls + space before parsing the scheme.
  const cleaned = href.replace(/[\t\n\r]/g, "").replace(/^[\u0000-\u0020]+/, "");
  const match = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(cleaned);
  return match ? match[1].toLowerCase() : null;
}

export function isSafeHref(href: string): boolean {
  const trimmed = href.trim();
  if (!trimmed) return false;
  const scheme = hrefScheme(trimmed);
  return scheme === null || ALLOWED_SCHEMES.has(scheme);
}

/**
 * Normalise a user-typed link target, or return null when it is not
 * safe to store. Bare domains (`example.com/x`) gain an https://
 * prefix so they do not become broken relative paths in the file.
 */
export function normalizeLinkHref(raw: string): string | null {
  const trimmed = raw.trim();
  if (!isSafeHref(trimmed)) return null;
  if (hrefScheme(trimmed) !== null) return trimmed;
  if (/^(?:[/#?]|\.\.?\/)/.test(trimmed)) return trimmed;
  // `note.md`, `folder/note.md` stay relative; `example.com` and
  // `example.com/path` are domains the user meant as web links.
  if (/^[^\s/:]+\.[a-zA-Z]{2,}(?:[/?#]|$)/.test(trimmed) && !/\.md(?:[?#]|$)/i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return trimmed;
}

/**
 * Normalise a link-card URL field, or null when it is not a web
 * link. Bare domains gain https:// (typing `example.com` into the
 * card editor used to be silently rejected on blur); non-http(s)
 * schemes never land on a card, whose body opens the URL.
 */
export function normalizeLinkCardUrl(raw: string): string | null {
  const normalized = normalizeLinkHref(raw);
  if (!normalized) return null;
  const scheme = hrefScheme(normalized);
  return scheme === "http" || scheme === "https" ? normalized : null;
}
