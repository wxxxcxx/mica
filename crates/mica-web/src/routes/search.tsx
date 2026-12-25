import { createFileRoute, stripSearchParams, useNavigate } from "@tanstack/react-router";
import { useAppContext } from "@/app/context";
import { SearchPage as SearchPageView } from "@/components/SearchPage";

function SearchPage() {
  const app = useAppContext();
  const { q } = Route.useSearch();
  const navigateToRoute = useNavigate();
  return (
    <SearchPageView
      lang={app.lang}
      prefs={app.prefs}
      notes={app.notes}
      tags={app.tags}
      query={q}
      onQueryChange={(nextQuery) => {
        // Typing updates ?q= in place (replace, no history entry per
        // keystroke, no scroll reset) so the URL stays shareable.
        void navigateToRoute({
          to: "/search",
          search: { q: nextQuery },
          replace: true,
          resetScroll: false,
        });
      }}
      scope={app.searchScope}
      onScopeChange={app.setSearchScope}
      autoFocus={app.searchAutoFocus}
      initialScroll={app.searchScrollRef.current}
      onScrollChange={(top) => {
        app.searchScrollRef.current = top;
      }}
      onBack={app.goBack}
      onOpenNote={app.openNote}
      onNavigate={app.navigate}
      onNewNote={app.openNewNote}
      onReindex={() => void app.reindex()}
      onToggleTheme={() => app.toggleTheme(app.resolvedTheme === "dark" ? "light" : "dark")}
      onToggleSource={() => window.dispatchEvent(new Event("mica:toggle-source"))}
    />
  );
}

export const Route = createFileRoute("/search")({
  // The search query defaults to an empty string. A numeric or boolean
  // value (for example ?q=123, which the search parser reads as a
  // number) is converted to its string form instead of being dropped;
  // arrays and objects fall back to empty.
  validateSearch: (search: Record<string, unknown>): { q: string } => ({
    q:
      typeof search.q === "string"
        ? search.q
        : typeof search.q === "number" || typeof search.q === "boolean"
          ? String(search.q)
          : "",
  }),
  search: {
    // Keep an empty query out of the URL instead of showing "?q=".
    middlewares: [stripSearchParams({ q: "" })],
  },
  component: SearchPage,
});
