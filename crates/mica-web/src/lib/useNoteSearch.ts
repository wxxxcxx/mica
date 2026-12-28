import { useEffect, useState } from "react";
import { apiClient } from "./api";
import type { SearchHit } from "./types";
import { useDebounced } from "@/components/ui";

export type NoteSearchOptions = {
  query: string;
  /** Maximum hits to request. */
  limit: number;
  /** When false the search does not run (e.g. palette closed). */
  enabled?: boolean;
};

/**
 * Debounced full-text search shared by the command palette and the
 * search page. An empty (or disabled) query clears hits; a failed
 * request reads as no hits, matching both callers' previous behaviour.
 */
export function useNoteSearch({ query, limit, enabled = true }: NoteSearchOptions): {
  hits: SearchHit[];
  searching: boolean;
  trimmed: string;
} {
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const debounced = useDebounced(query, 180);
  const trimmed = debounced.trim();

  useEffect(() => {
    if (!enabled) return;
    if (!trimmed) {
      setHits([]);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    void apiClient
      .search(trimmed, { limit })
      .then((result) => {
        if (!cancelled) setHits(result);
      })
      .catch(() => {
        if (!cancelled) setHits([]);
      })
      .finally(() => {
        if (!cancelled) setSearching(false);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, trimmed, limit]);

  return { hits, searching, trimmed };
}
