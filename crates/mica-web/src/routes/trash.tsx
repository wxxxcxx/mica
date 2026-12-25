import { createFileRoute } from "@tanstack/react-router";
import { useAppContext } from "@/app/context";
import { TrashView } from "@/components/UtilityViews";

function TrashPage() {
  const app = useAppContext();
  return (
    <TrashView
      lang={app.lang}
      prefs={app.prefs}
      onRefresh={() => void app.refreshData()}
      onToast={app.toast}
    />
  );
}

export const Route = createFileRoute("/trash")({
  component: TrashPage,
});
