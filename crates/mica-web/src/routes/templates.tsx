import { createFileRoute } from "@tanstack/react-router";
import { useAppContext } from "@/app/context";
import { TemplatesView } from "@/components/templates/TemplatesView";

function TemplatesPage() {
  const app = useAppContext();
  return (
    <TemplatesView
      lang={app.lang}
      prefs={app.prefs}
      onOpenNote={app.openNote}
      onRefresh={() => void app.refreshData()}
      onToast={app.toast}
    />
  );
}

export const Route = createFileRoute("/templates")({
  component: TemplatesPage,
});
