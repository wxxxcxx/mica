import { createFileRoute } from "@tanstack/react-router";

// Placeholder page component; the next batch wires the real inbox page here.
function InboxPage() {
  return null;
}

export const Route = createFileRoute("/inbox")({
  component: InboxPage,
});
