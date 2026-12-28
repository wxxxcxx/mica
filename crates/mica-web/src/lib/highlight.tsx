import type { ReactNode } from "react";

export type HighlightOptions = {
  /** Drop a leading "#" from the query (tag-mode searches). */
  stripHashPrefix?: boolean;
  /** Stagger the CSS wipe-in (hl-wipe) across matches in one row. */
  stagger?: boolean;
};

/**
 * Wrap every case-insensitive occurrence of the query in <mark>.
 * Returns the plain text when the query is empty or matches nothing.
 */
export function highlightMatches(
  text: string,
  query: string,
  options: HighlightOptions = {},
): ReactNode {
  const q = options.stripHashPrefix ? query.trim().replace(/^#/, "") : query.trim();
  if (!q) return text;
  const lower = text.toLowerCase();
  const needle = q.toLowerCase();
  const parts: ReactNode[] = [];
  let start = 0;
  let index = lower.indexOf(needle, start);
  let key = 0;
  while (index !== -1) {
    if (index > start) parts.push(text.slice(start, index));
    parts.push(
      options.stagger ? (
        <mark key={key} style={{ animationDelay: `${80 + Math.min(key, 8) * 40}ms` }}>
          {text.slice(index, index + q.length)}
        </mark>
      ) : (
        <mark key={key}>{text.slice(index, index + q.length)}</mark>
      ),
    );
    key++;
    start = index + q.length;
    index = lower.indexOf(needle, start);
  }
  if (start < text.length) parts.push(text.slice(start));
  return parts.length ? parts : text;
}
