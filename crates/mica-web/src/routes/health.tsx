import { createFileRoute } from "@tanstack/react-router";
import { useAppContext } from "@/app/context";
import { HealthView } from "@/components/UtilityViews";

function HealthPage() {
  const app = useAppContext();
  return (
    <HealthView
      lang={app.lang}
      onOpenNote={app.openNote}
      onRefresh={() => void app.refreshData()}
      onToast={app.toast}
    />
  );
}

export const Route = createFileRoute("/health")({
  component: HealthPage,
});
