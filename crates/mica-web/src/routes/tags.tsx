import { createFileRoute } from "@tanstack/react-router";
import { useAppContext } from "@/app/context";
import { TagsView } from "@/components/TagsView";

function TagsPage() {
  const app = useAppContext();
  return (
    <TagsView
      lang={app.lang}
      prefs={app.prefs}
      notes={app.notes}
      onOpenTag={app.openTagSearch}
      onOpenNote={app.openNote}
      onRefresh={() => void app.refreshData()}
      onToast={app.toast}
    />
  );
}

export const Route = createFileRoute("/tags")({
  component: TagsPage,
});
