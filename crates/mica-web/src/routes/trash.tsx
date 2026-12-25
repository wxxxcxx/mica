import { createFileRoute } from "@tanstack/react-router";

// Placeholder page component; the next batch wires the real trash page here.
function TrashPage() {
  return null;
}

export const Route = createFileRoute("/trash")({
  component: TrashPage,
});
