import { createFileRoute } from "@tanstack/react-router";

// Placeholder page component; the next batch wires the real health page here.
function HealthPage() {
  return null;
}

export const Route = createFileRoute("/health")({
  component: HealthPage,
});
