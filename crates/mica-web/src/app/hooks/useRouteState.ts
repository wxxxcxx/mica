// Routing state: the TanStack Router location is the single source
// of truth for view / editor note / files directory / search query;
// this hook derives those, remembers the last visit to each page,
// and tracks forward-history availability. Extracted verbatim from
// the app layout.
import { useEffect, useRef, useState } from "react";
import {
  useCanGoBack,
  useMatches,
  useNavigate,
  useParams,
  useRouter,
  useSearch,
} from "@tanstack/react-router";
import type { ViewName } from "@/components/Sidebar";

// Leaf route id to the shell view name used by the sidebar, top bar and
// mobile tab bar. The catch-all route redirects home in beforeLoad, so it
// only maps to "home" for the brief moment before the redirect commits.
const VIEW_BY_ROUTE_ID: Record<string, ViewName> = {
  "/": "home",
  "/note/$": "editor",
  "/files/": "files",
  "/files/$": "files",
  "/search": "search",
  "/inbox": "inbox",
  "/graph": "graph",
  "/templates": "templates",
  "/health": "health",
  "/attachments": "attachments",
  "/trash": "trash",
  "/tags": "tags",
  "/settings": "settings",
  "/$": "home",
};

export const PRIMARY_VIEWS: readonly ViewName[] = ["home", "files", "search", "inbox"];
export const LAST_NOTE_KEY = "mica.lastNote.v1";

export type UseRouteStateOptions = {
  // Shell reconciliation on browser history movement (close the
  // mobile sidebar; drop search autofocus on back/forward). Setters
  // only, so the first-render closure the subscription captures
  // stays valid for the layout's lifetime.
  onHistoryChange: (actionType: string) => void;
};

export function useRouteState(options: UseRouteStateOptions) {
  const { onHistoryChange } = options;
  const router = useRouter();
  const navigateToRoute = useNavigate();
  const matches = useMatches();
  const routeParams = useParams({ strict: false }) as { _splat?: string };
  const routeSearch = useSearch({ strict: false }) as { q?: string };
  const canGoBackInHistory = useCanGoBack();

  // The TanStack Router location is the single source of truth for the
  // current view, editor note, files directory and search query.
  const leafRouteId = matches[matches.length - 1]?.routeId ?? "/";
  const view: ViewName = VIEW_BY_ROUTE_ID[leafRouteId] ?? "home";
  // A trailing slash on a deep link ("/note/a.md/", "/files/dir/") is
  // not part of the note or directory path.
  const splatPath = routeParams._splat?.replace(/\/+$/, "") || null;
  const editorSelected = view === "editor" ? splatPath : null;
  const filesDirParam = view === "files" ? splatPath : null;
  const searchQueryParam = view === "search" ? routeSearch.q ?? "" : "";

  // Remembered routing values from the last visit to each page, so the
  // sidebar keeps highlighting the open note, navigating to Files returns
  // to the drilled directory, and the search page keeps its query.
  const [lastSelected, setLastSelected] = useState<string | null>(editorSelected);
  const [lastFilesDir, setLastFilesDir] = useState<string | null>(filesDirParam);
  const [lastSearchQuery, setLastSearchQuery] = useState(searchQueryParam);
  const [initialPathname] = useState(() => window.location.pathname);

  useEffect(() => {
    if (editorSelected) {
      setLastSelected(editorSelected);
      try {
        localStorage.setItem(LAST_NOTE_KEY, editorSelected);
      } catch {
        // storage unavailable; startup falls back to home
      }
    }
  }, [editorSelected]);
  useEffect(() => {
    if (view === "files") setLastFilesDir(filesDirParam);
  }, [view, filesDirParam]);
  useEffect(() => {
    if (view === "search") setLastSearchQuery(searchQueryParam);
  }, [view, searchQueryParam]);

  const selected = editorSelected ?? lastSelected;
  const filesDir = view === "files" ? filesDirParam : lastFilesDir;
  const searchQuery = view === "search" ? searchQueryParam : lastSearchQuery;
  const [canForward, setCanForward] = useState(false);
  // Latest URL-named note, for dropping stale detail responses that
  // resolve after a switch (the fetch effect cancels its own, but
  // reloadSelectedNote below has no effect cleanup to cancel with).
  const editorSelectedRef = useRef(editorSelected);
  editorSelectedRef.current = editorSelected;
  // Highest history index reached in this session; forward navigation is
  // available while the current index is below it. A push truncates the
  // forward stack, so the maximum resets to the pushed index.
  const maxHistoryIndexRef = useRef(router.history.location.state.__TSR_index ?? 0);

  // Track forward availability and reconcile shell state with browser
  // back/forward, which bypass the navigation callbacks.
  useEffect(() => {
    return router.history.subscribe(({ location: nextLocation, action }) => {
      const index = nextLocation.state.__TSR_index ?? 0;
      if (action.type === "PUSH") {
        maxHistoryIndexRef.current = index;
      } else if (index > maxHistoryIndexRef.current) {
        maxHistoryIndexRef.current = index;
      }
      setCanForward(maxHistoryIndexRef.current > index);
      onHistoryChange(action.type);
    });
  }, [router]);

  return {
    router,
    navigateToRoute,
    view,
    editorSelected,
    filesDirParam,
    searchQueryParam,
    selected,
    filesDir,
    searchQuery,
    initialPathname,
    setLastSelected,
    setLastFilesDir,
    canForward,
    canGoBackInHistory,
    editorSelectedRef,
  };
}
