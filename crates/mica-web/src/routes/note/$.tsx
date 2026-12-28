import { createFileRoute, redirect } from "@tanstack/react-router";
import { useVaultContext, useEditorContext } from "@/app/context";
import { EditorEmpty, EditorView } from "@/pages/EditorView";
import { NoteLoadingPreview } from "@/pages/NoteLoadingPreview";
import { findNoteSummary, isNotePending } from "@/lib/noteLoading";

function NotePage() {
  const vault = useVaultContext();
  const editor = useEditorContext();
  const { _splat } = Route.useParams();
  const { note } = editor;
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
    noteLoading: editor.noteLoading,
  });
  if (pending) {
    return (
      <NoteLoadingPreview
        summary={findNoteSummary(vault.notes, target)}
        targetPath={target}
      />
    );
  }
  if (!note) {
    // Settled without a note (fetch failed; 404 already redirects
    // home in the layout).
    return <EditorEmpty />;
  }
  return <EditorView note={note} />;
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
