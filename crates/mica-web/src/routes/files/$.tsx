import { createFileRoute } from "@tanstack/react-router";

// Placeholder page component; the next batch wires the real files page here.
// The splat parameter carries the directory path below "/files/".
function FilesDirectoryPage() {
  return null;
}

export const Route = createFileRoute("/files/$")({
  component: FilesDirectoryPage,
});
