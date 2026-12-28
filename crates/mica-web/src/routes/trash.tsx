import { createFileRoute } from "@tanstack/react-router";
import { TrashView } from "@/pages/UtilityViews";

export const Route = createFileRoute("/trash")({
  component: TrashView,
});
