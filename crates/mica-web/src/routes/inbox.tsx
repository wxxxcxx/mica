import { createFileRoute } from "@tanstack/react-router";
import { InboxView } from "@/pages/InboxView";

export const Route = createFileRoute("/inbox")({
  component: InboxView,
});
