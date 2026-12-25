import { createFileRoute } from "@tanstack/react-router";
import { useAppContext } from "@/app/context";
import { SettingsView } from "@/components/SettingsView";

function SettingsPage() {
  const app = useAppContext();
  return (
    <SettingsView
      lang={app.lang}
      prefs={app.prefs}
      setPrefs={app.setPrefs}
      auth={app.auth ?? { auth_enabled: false, authenticated: true }}
      indexStatus={app.indexStatus}
      reindexing={app.reindexing}
      trashCount={app.trashCount}
      healthCount={app.healthCount}
      onReindex={() => void app.reindex()}
      onNavigate={app.navigate}
      onRefresh={() => void app.refreshData()}
      onLogout={() => void app.logout()}
      onToast={app.toast}
    />
  );
}

export const Route = createFileRoute("/settings")({
  component: SettingsPage,
});
