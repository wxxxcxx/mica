import { createFileRoute } from "@tanstack/react-router";
import { useAppContext } from "@/app/context";
import { HomeView } from "@/components/HomeView";
import type { InboxItem } from "@/lib/types";

function HomePage() {
  const app = useAppContext();
  return (
    <HomeView
      lang={app.lang}
      prefs={app.prefs}
      nickname={app.auth?.nickname || app.auth?.username || "Mica"}
      dataReady={app.dataReady}
      notes={app.notes}
      tags={app.tags}
      inboxCount={app.inboxCount}
      audit={app.audit}
      activity={app.activity}
      onOpenNote={app.openNote}
      onOpenTag={app.openTagSearch}
      onNavigate={app.navigate}
      onOpenSearch={() => app.openSearch("")}
      onCaptured={(item: InboxItem) => {
        void app.refreshData();
        if (app.prefs.captureOpen) app.openNote(item.path);
      }}
      onToast={app.toast}
      onNewNote={app.openNewNote}
    />
  );
}

export const Route = createFileRoute("/")({
  component: HomePage,
});
