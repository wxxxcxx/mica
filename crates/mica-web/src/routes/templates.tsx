import { createFileRoute } from "@tanstack/react-router";
import { useAppContext } from "@/app/context";
import { TemplatesView } from "@/components/UtilityViews";

function TemplatesPage() {
  const app = useAppContext();
  return (
    <TemplatesView
      lang={app.lang}
      onOpenNote={app.openNote}
      onRefresh={() => void app.refreshData()}
      onToast={app.toast}
    />
  );
}

export const Route = createFileRoute("/templates")({
  component: TemplatesPage,
});
