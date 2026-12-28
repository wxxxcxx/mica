import { createFileRoute } from "@tanstack/react-router";
import { TagsView } from "@/pages/TagsView";

export const Route = createFileRoute("/tags")({
  component: TagsView,
});
