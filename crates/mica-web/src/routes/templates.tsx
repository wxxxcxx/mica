import { createFileRoute } from "@tanstack/react-router";
import { TemplatesView } from "@/pages/TemplatesView";

export const Route = createFileRoute("/templates")({
  component: TemplatesView,
});
