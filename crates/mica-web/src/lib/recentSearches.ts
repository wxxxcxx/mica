// Recent searches are a local preference (design: kept on this device,
// never in the vault), shared by the command palette and the search page.
const RECENT_KEY = "mica.recentSearches.v1";
export const MAX_RECENT_SEARCHES = 8;

export function loadRecentSearches(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      .slice(0, MAX_RECENT_SEARCHES);
  } catch {
    return [];
  }
}

export function saveRecentSearches(items: string[]) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(items.slice(0, MAX_RECENT_SEARCHES)));
  } catch {
    // storage may be unavailable; recent searches stay in memory
  }
}

/** Record a query at the front, de-duplicated case-insensitively. */
export function recordRecentSearch(items: string[], query: string): string[] {
  const q = query.trim();
  if (!q) return items;
  return [q, ...items.filter((item) => item.toLowerCase() !== q.toLowerCase())].slice(
    0,
    MAX_RECENT_SEARCHES,
  );
}
