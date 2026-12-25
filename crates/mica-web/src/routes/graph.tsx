import { createFileRoute } from "@tanstack/react-router";

// Placeholder page component; the next batch wires the real graph page here.
function GraphPage() {
  return null;
}

export const Route = createFileRoute("/graph")({
  component: GraphPage,
});
