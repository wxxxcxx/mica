import { createFileRoute } from "@tanstack/react-router";
import { AttachmentsView } from "@/pages/UtilityViews";

export const Route = createFileRoute("/attachments")({
  component: AttachmentsView,
});
