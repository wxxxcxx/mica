import { createFileRoute, redirect } from "@tanstack/react-router";
import { useAppContext } from "@/app/context";
import { EditorEmpty, EditorView } from "@/components/EditorView";
import { EditorSkeleton, useDelayedSkeleton } from "@/components/LoadingSkeleton";

function NotePage() {
  const app = useAppContext();
  const { _splat } = Route.useParams();
  const { note } = app;
  const target = _splat?.replace(/\/+$/, "") ?? "";
  // The loaded note is not the one the URL names while a fetch is in
  // flight (first open, or switching notes). Fast loads keep showing
  // the previous note and swap straight to the new one; only a load
  // still pending after the skeleton delay shows the placeholder.
  const pending = app.noteLoading && note?.path !== target;
  const showSkeleton = useDelayedSkeleton(pending);
  if (showSkeleton) {
    return <EditorSkeleton lang={app.lang} pageWidth={app.prefs.pageWidth} />;
  }
  if (!note) {
    // Still fetching the first note: blank for the delay window rather
    // than flashing "choose a note"; a settled failure keeps the
    // empty state (404 already redirects home in the layout).
    if (pending) return <div className="editor-view" aria-busy="true" />;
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
