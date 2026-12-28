import { createFileRoute } from "@tanstack/react-router";
import { useAppContext } from "@/app/context";
import { FilesView } from "@/components/FilesView";

function FilesDirectoryPage() {
  const app = useAppContext();
  const { _splat } = Route.useParams();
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
      currentDir={_splat?.replace(/\/+$/, "") || null}
      onCurrentDirChange={app.drillDir}
      onOpenNote={app.openNote}
      onRefresh={() => void app.refreshData()}
      onOpenHistory={app.setHistoryPath}
      onToast={app.toast}
    />
  );
}

// The splat parameter carries the directory path below "/files/".
export const Route = createFileRoute("/files/$")({
  component: FilesDirectoryPage,
});
