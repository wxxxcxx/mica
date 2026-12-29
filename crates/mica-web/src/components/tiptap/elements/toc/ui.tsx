// TOC UI: the NodeView that lists the note's headings and scrolls to them.
import { useTapTracker } from "../../tapmodel";
import type { EditorHostRef } from "../../host";
import { tr } from "@/lib/i18n";
import { useTranslation } from "@/app/preferences";
import { NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react";
import { useEffect, useState } from "react";
function TocView({ editor, hostRef, getPos, selected }: ReactNodeViewProps & { hostRef: EditorHostRef }) {
  const host = hostRef.current;
  const { lang } = useTranslation();
  const tap = useTapTracker(editor, getPos);
  const [, setTick] = useState(0);
  useEffect(() => {
    const update = () => setTick((v) => v + 1);
    editor.on("transaction", update);
    return () => { editor.off("transaction", update); };
  }, [editor]);
  const headings: { pos: number; level: number; text: string }[] = [];
  editor.state.doc.forEach((child, offset) => {
    if (child.type.name === "heading" && child.textContent.trim()) {
      headings.push({ pos: offset, level: Number(child.attrs.level ?? 1), text: child.textContent.trim() });
    }
  });
  // Mobile tap model: first tap anywhere on the TOC (title, empty
  // state, or an entry) selects the block; a second tap on an
  // entry jumps to that heading. Desktop clicks jump immediately.
  // Trade-off accepted: one extra tap to navigate on phones, in
  // exchange for the TOC being selectable / movable / deletable
  // like every other rendered block instead of a jump-only trap.
  const onTocSurfaceClick = (event: React.MouseEvent<HTMLElement>) => {
    if ((event.target as HTMLElement).closest(".mica-toc-item")) return;
    if (tap.decision("toc") === "select") tap.select();
  };
  return (
    <NodeViewWrapper
      className="mica-toc"
      contentEditable={false}
      data-selected={selected || undefined}
      onPointerDown={tap.onPointerDown}
      onMouseDown={tap.onMouseDown}
      onClick={onTocSurfaceClick}
    >
      <div className="mica-toc-title">{tr(lang, "目录", "Table of contents")}</div>
      {headings.length === 0 ? (
        <div className="mica-toc-empty">{tr(lang, "暂无标题", "No headings yet")}</div>
      ) : headings.map((heading) => (
        <button
          key={heading.pos}
          type="button"
          className="mica-toc-item"
          style={{ paddingLeft: `${(heading.level - 1) * 16 + 6}px` }}
          onMouseDown={(event) => {
            event.preventDefault();
            if (!host.session.readOnly) tap.onMouseDown(event);
          }}
          onClick={(event) => {
            event.stopPropagation();
            if (!host.session.readOnly && tap.decision("toc") === "select") {
              tap.select();
              return;
            }
            if (!host.session.readOnly) {
              editor.chain().focus().setTextSelection(heading.pos + 1).run();
            }
            (editor.view.nodeDOM(heading.pos) as HTMLElement | null)?.scrollIntoView({ block: "center", behavior: "smooth" });
          }}
        >
          {heading.text}
        </button>
      ))}
    </NodeViewWrapper>
  );
}

export function makeTocView(hostRef: EditorHostRef) {
  return (props: ReactNodeViewProps) => <TocView {...props} hostRef={hostRef} />;
}
