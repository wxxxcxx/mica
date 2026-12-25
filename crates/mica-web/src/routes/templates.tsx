import { createFileRoute } from "@tanstack/react-router";

// Placeholder page component; the next batch wires the real templates page here.
function TemplatesPage() {
  return null;
}

export const Route = createFileRoute("/templates")({
  component: TemplatesPage,
});
