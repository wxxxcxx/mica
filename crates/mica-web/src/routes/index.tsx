import { createFileRoute } from "@tanstack/react-router";

// Placeholder page component; the next batch wires the real home page here.
function HomePage() {
  return null;
}

export const Route = createFileRoute("/")({
  component: HomePage,
});
