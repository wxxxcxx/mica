import { createFileRoute } from "@tanstack/react-router";
import { GraphView } from "@/pages/GraphView";

export const Route = createFileRoute("/graph")({
  component: GraphView,
});
