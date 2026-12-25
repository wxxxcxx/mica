import { createFileRoute, redirect } from "@tanstack/react-router";
import { useAppContext } from "@/app/context";
import { EditorEmpty, EditorView } from "@/components/EditorView";
import { apiClient } from "@/lib/api";
import { tr } from "@/lib/i18n";

function NotePage() {
  const app = useAppContext();
  const { note, selected } = app;
  if (!note) {
    return <EditorEmpty lang={app.lang} />;
  }
  return (
    <EditorView
      lang={app.lang}
      prefs={app.prefs}
      note={note}
      allNotes={app.notes}
      attachments={app.attachments}
      onSaved={(updated) => {
        app.setNote(updated);
        void app.refreshData();
      }}
      onOpenNote={app.openNote}
      onWiki={(target, embed) => void app.handleWiki(target, embed)}
      onOpenTag={app.openTagSearch}
      onToast={app.toast}
      onOpenHistory={() => app.setHistoryPath(note.path)}
      onReload={() => {
        if (selected) {
          void apiClient
            .note(selected)
            .then((detail) => {
              app.setNote(detail);
              app.toast(tr(app.lang, "已载入最新内容", "Loaded latest version"), "success");
            })
            .catch((err) => app.toast(err instanceof Error ? err.message : "Reload failed", "error"));
        }
      }}
      onSaveStateChange={app.setSaveState}
      onRegisterFlush={app.registerEditorFlush}
      rightOpen={app.rightOpen}
      onToggleRight={app.toggleRight}
    />
  );
}

export const Route = createFileRoute("/note/$")({
  // The splat parameter carries the note path below "/note/"; an empty
  // splat (bare "/note" or "/note/") goes home instead of opening an
  // editor for nothing.
  beforeLoad: ({ params }) => {
    if (!params._splat) {
      throw redirect({ to: "/", replace: true });
    }
  },
  component: NotePage,
});
