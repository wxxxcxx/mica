import { createFileRoute } from "@tanstack/react-router";
import { useAppContext } from "@/app/context";
import { GraphView } from "@/components/UtilityViews";

function GraphPage() {
  const app = useAppContext();
  return (
    <GraphView
      lang={app.lang}
      onOpenNote={app.openNote}
      onOpenTag={app.openTagSearch}
      onToast={app.toast}
    />
  );
}

export const Route = createFileRoute("/graph")({
  component: GraphPage,
});
