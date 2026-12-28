import { createFileRoute } from "@tanstack/react-router";
import { FilesView } from "@/pages/FilesView";

function FilesPage() {
  return <FilesView currentDir={null} />;
}

// This index route matches "/files" exactly (the vault root directory).
export const Route = createFileRoute("/files/")({
  component: FilesPage,
});
