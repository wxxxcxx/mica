import { createFileRoute, stripSearchParams } from "@tanstack/react-router";

// Placeholder page component; the next batch wires the real search page here.
function SearchPage() {
  return null;
}

export const Route = createFileRoute("/search")({
  // The search query defaults to an empty string, and any non-string value
  // in the URL (for example a number or an array) falls back to empty.
  validateSearch: (search: Record<string, unknown>): { q: string } => ({
    q: typeof search.q === "string" ? search.q : "",
  }),
  search: {
    // Keep an empty query out of the URL instead of showing "?q=".
    middlewares: [stripSearchParams({ q: "" })],
  },
  component: SearchPage,
});
