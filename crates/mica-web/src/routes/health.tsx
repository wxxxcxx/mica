import { createFileRoute } from "@tanstack/react-router";
import { HealthView } from "@/pages/UtilityViews";

export const Route = createFileRoute("/health")({
  component: HealthView,
});
