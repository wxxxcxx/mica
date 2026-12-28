import { createFileRoute } from "@tanstack/react-router";
import { FilesView } from "@/pages/FilesView";

function FilesDirectoryPage() {
  const { _splat } = Route.useParams();
  return <FilesView currentDir={_splat?.replace(/\/+$/, "") || null} />;
}

// The splat parameter carries the directory path below "/files/".
export const Route = createFileRoute("/files/$")({
  component: FilesDirectoryPage,
});
