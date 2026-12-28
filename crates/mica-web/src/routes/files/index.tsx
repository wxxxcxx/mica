import { createFileRoute } from "@tanstack/react-router";
import { useAppContext } from "@/app/context";
import { FilesView } from "@/components/FilesView";

function FilesPage() {
  const app = useAppContext();
  return (
    <FilesView
      lang={app.lang}
      prefs={app.prefs}
      dataReady={app.dataReady}
      notes={app.notes}
      folders={app.folders}
      folderIcons={app.folderIcons}
      templates={app.templates}
      selected={app.selected}
      currentDir={null}
      onCurrentDirChange={app.drillDir}
      onOpenNote={app.openNote}
      onRefresh={() => void app.refreshData()}
      onOpenHistory={app.setHistoryPath}
      onToast={app.toast}
    />
  );
}

// This index route matches "/files" exactly (the vault root directory).
export const Route = createFileRoute("/files/")({
  component: FilesPage,
});
