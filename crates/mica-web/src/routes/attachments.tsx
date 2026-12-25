import { createFileRoute } from "@tanstack/react-router";

// Placeholder page component; the next batch wires the real attachments page here.
function AttachmentsPage() {
  return null;
}

export const Route = createFileRoute("/attachments")({
  component: AttachmentsPage,
});
