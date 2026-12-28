import { createFileRoute, stripSearchParams, useNavigate } from "@tanstack/react-router";
import { SearchPage as SearchPageView } from "@/pages/SearchPage";

function SearchPage() {
  const { q } = Route.useSearch();
  const navigateToRoute = useNavigate();
  return (
    <SearchPageView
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
    />
  );
}

export const Route = createFileRoute("/search")({
  // The search query defaults to an empty string. The custom search
  // serializer (lib/searchParams) keeps ?q=123 literal, so q arrives
  // as a string; the number/boolean coercion only guards hand-edited
  // or legacy URLs, and arrays/objects fall back to empty.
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
