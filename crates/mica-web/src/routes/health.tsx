import { createFileRoute } from "@tanstack/react-router";
import { HealthView } from "@/pages/HealthView";

export const Route = createFileRoute("/health")({
  component: HealthView,
});
