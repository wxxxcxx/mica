import { createFileRoute } from "@tanstack/react-router";
import { GraphView } from "@/pages/UtilityViews";

export const Route = createFileRoute("/graph")({
  component: GraphView,
});
