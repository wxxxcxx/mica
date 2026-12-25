import { createFileRoute } from "@tanstack/react-router";
import { useAppContext } from "@/app/context";
import { InboxView } from "@/components/UtilityViews";

function InboxPage() {
  const app = useAppContext();
  return (
    <InboxView
      lang={app.lang}
      prefs={app.prefs}
      onOpenNote={app.openNote}
      onRefresh={() => void app.refreshData()}
      onToast={app.toast}
    />
  );
}

export const Route = createFileRoute("/inbox")({
  component: InboxPage,
});
