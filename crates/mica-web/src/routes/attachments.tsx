import { createFileRoute } from "@tanstack/react-router";
import { useAppContext } from "@/app/context";
import { AttachmentsView } from "@/components/UtilityViews";

function AttachmentsPage() {
  const app = useAppContext();
  return (
    <AttachmentsView
      lang={app.lang}
      prefs={app.prefs}
      onOpenNote={app.openNote}
      onRefresh={() => void app.refreshData()}
      onToast={app.toast}
    />
  );
}

export const Route = createFileRoute("/attachments")({
  component: AttachmentsPage,
});
