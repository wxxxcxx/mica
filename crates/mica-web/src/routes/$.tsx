import { createFileRoute } from "@tanstack/react-router";

// Placeholder catch-all page component; the next batch redirects unknown
// paths from here.
function CatchAllPage() {
  return null;
}

export const Route = createFileRoute("/$")({
  component: CatchAllPage,
});
