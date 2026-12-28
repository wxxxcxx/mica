import { createFileRoute } from "@tanstack/react-router";
import { AttachmentsView } from "@/pages/AttachmentsView";

export const Route = createFileRoute("/attachments")({
  component: AttachmentsView,
});
