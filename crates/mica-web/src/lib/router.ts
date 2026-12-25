import type { ViewName } from "@/components/Sidebar";

// HTML5 History routing: every view has a shareable URL, so refresh,
// back/forward and copied links land on the same page.
//   /                     home
//   /files[/<dir...>]     files page, optionally drilled into a directory
//   /note/<path...>       editor for one note (vault-relative path)
//   /search?q=<query>     search page
//   /inbox /graph /templates /health /attachments /trash /tags /settings
export type RouteState = {
  view: ViewName;
  selected: string | null;
  dir: string | null;
  query: string;
};

const SIMPLE_VIEWS: readonly ViewName[] = [
  "inbox",
  "graph",
  "templates",
  "health",
  "attachments",
  "trash",
  "tags",
  "settings",
];

function encodeSegments(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

function decodeSegments(segments: string[]): string | null {
  try {
    const decoded = segments.map(decodeURIComponent).join("/");
    return decoded || null;
  } catch {
    return null;
  }
}

export function routePath(route: RouteState): string {
  switch (route.view) {
    case "home":
      return "/";
    case "files":
      return route.dir ? `/files/${encodeSegments(route.dir)}` : "/files";
    case "editor":
      return route.selected ? `/note/${encodeSegments(route.selected)}` : "/";
    case "search":
      return route.query ? `/search?q=${encodeURIComponent(route.query)}` : "/search";
    default:
      return `/${route.view}`;
  }
}

export function parseRoute(pathname: string, search: string): RouteState {
  const segments = pathname.split("/").filter(Boolean);
  const [head, ...rest] = segments;
  if (!head) return { view: "home", selected: null, dir: null, query: "" };
  if (head === "files") {
    return { view: "files", selected: null, dir: decodeSegments(rest), query: "" };
  }
  if (head === "note") {
    const selected = decodeSegments(rest);
    return selected
      ? { view: "editor", selected, dir: null, query: "" }
      : { view: "home", selected: null, dir: null, query: "" };
  }
  if (head === "search") {
    const query = new URLSearchParams(search).get("q") ?? "";
    return { view: "search", selected: null, dir: null, query };
  }
  if ((SIMPLE_VIEWS as readonly string[]).includes(head)) {
    return { view: head as ViewName, selected: null, dir: null, query: "" };
  }
  return { view: "home", selected: null, dir: null, query: "" };
}

export function currentRoute(): RouteState {
  return parseRoute(window.location.pathname, window.location.search);
}

export function sameRoute(a: RouteState, b: RouteState): boolean {
  return routePath(a) === routePath(b);
}
