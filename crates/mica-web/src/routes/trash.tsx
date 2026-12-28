import { createFileRoute } from "@tanstack/react-router";
import { TrashView } from "@/pages/TrashView";

export const Route = createFileRoute("/trash")({
  component: TrashView,
});
