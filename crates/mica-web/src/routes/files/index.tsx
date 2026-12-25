import { createFileRoute } from "@tanstack/react-router";

// Placeholder page component; the next batch wires the real files page here.
// This index route matches "/files" exactly.
function FilesPage() {
  return null;
}

export const Route = createFileRoute("/files/")({
  component: FilesPage,
});
