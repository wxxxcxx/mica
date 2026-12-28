import { createFileRoute, redirect } from "@tanstack/react-router";
import { useAppContext } from "@/app/context";
import { EditorEmpty, EditorView } from "@/components/EditorView";
import { NoteLoadingPreview } from "@/components/NoteLoadingPreview";
import { findNoteSummary, isNotePending } from "@/lib/noteLoading";

function NotePage() {
  const app = useAppContext();
  const { _splat } = Route.useParams();
  const { note } = app;
  const target = _splat?.replace(/\/+$/, "") ?? "";
  // Progressive open (design renderNote): while the detail request is
  // in flight, the properties head renders immediately from the
  // cached note summary and only the body waits — never the previous
  // note, a full-page skeleton, or a blank frame. The editor mounts
  // once the detail lands and its body BlurFades in under the head
  // that is already on screen.
  const pending = isNotePending({
    targetPath: target,
    loadedPath: note?.path ?? null,
    noteLoading: app.noteLoading,
  });
  if (pending) {
    return (
      <NoteLoadingPreview
        lang={app.lang}
        prefs={app.prefs}
        summary={findNoteSummary(app.notes, target)}
        targetPath={target}
      />
    );
  }
  if (!note) {
    // Settled without a note (fetch failed; 404 already redirects
    // home in the layout).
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
      onSaveStateChange={app.setSaveState}
      onRegisterFlush={app.registerEditorFlush}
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
