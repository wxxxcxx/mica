import { createFileRoute } from "@tanstack/react-router";

// Placeholder page component; the next batch wires the real tags page here.
function TagsPage() {
  return null;
}

export const Route = createFileRoute("/tags")({
  component: TagsPage,
});
