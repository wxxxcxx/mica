// Shared NodeView and TeX editor for inline and block math.
import { Button } from "../../../ui/button";
import { Popover, PopoverAnchor, PopoverContent } from "../../../ui/popover";
import { Textarea } from "../../../ui/textarea";
import { MotionIn } from "../../official";
import { useTapTracker } from "../../tapmodel";
import { useReadOnlyTick } from "../../extensions/readOnlyGuard";
import type { EditorHostRef } from "../../host";
import { tr } from "@/lib/i18n";
import { useTranslation } from "@/app/preferences";
import { NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react";
import katex from "katex";
import { useEffect, useRef, useState } from "react";

function MathEditor({
  latex,
  block,
  onSave,
  onCancel,
}: {
  latex: string;
  block: boolean;
  onSave: (latex: string) => void;
  onCancel: () => void;
}) {
  const { lang } = useTranslation();
  const [draft, setDraft] = useState(latex);
  const previewRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!previewRef.current) return;
    try {
      katex.render(draft || "\\ ", previewRef.current, { displayMode: block, throwOnError: false });
    } catch {
      previewRef.current.textContent = draft;
    }
  }, [draft, block]);
  return (
    <div className="mica-math-editor" contentEditable={false}>
      <Textarea
        autoFocus
        value={draft}
        rows={block ? 3 : 1}
        className="mono min-h-0 resize-y text-[13.5px]"
        aria-label={tr(lang, "TeX 公式", "TeX formula")}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey || !block)) {
            event.preventDefault();
            onSave(draft.trim());
          } else if (event.key === "Escape") {
            event.preventDefault();
            onCancel();
          }
          event.stopPropagation();
        }}
        onMouseDown={(event) => event.stopPropagation()}
      />
      <span ref={previewRef} className="mica-math-preview" />
      <span className="mica-math-actions">
        <Button
          type="button"
          size="sm"
          className="transition-transform motion-safe:active:scale-95"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onSave(draft.trim())}
        >
          {tr(lang, "确定", "Done")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="transition-transform motion-safe:active:scale-95"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onCancel}
        >
          {tr(lang, "取消", "Cancel")}
        </Button>
      </span>
    </div>
  );
}

export function makeMathView(block: boolean, hostRef: EditorHostRef) {
  return function MathView({ node, updateAttributes, editor, getPos, selected }: ReactNodeViewProps) {
    useReadOnlyTick(editor);
    const { lang } = useTranslation();
    const [editing, setEditing] = useState(false);
    const ref = useRef<HTMLElement>(null);
    const latex = String(node.attrs.latex ?? "");
    const tap = useTapTracker(editor, getPos);
    // Block math is two-stage on every pointer (AFFiNE desktop and
    // mobile alike): first click selects, second click or the edit
    // button opens the editor, confirm/cancel returns to selected.
    // Inline math sits inside text and keeps click-to-edit.
    const closeEditor = () => {
      setEditing(false);
      if (block) tap.select();
    };
    useEffect(() => {
      if (editing || !ref.current) return;
      try {
        katex.render(latex, ref.current, { displayMode: block, throwOnError: false });
      } catch {
        ref.current.textContent = latex;
      }
    }, [latex, editing]);
    return (
      <NodeViewWrapper
        as={block ? "div" : "span"}
        className={block ? "mica-block-math" : "mica-inline-math"}
        data-type={block ? "block-math" : "inline-math"}
        data-selected={(block && selected) || undefined}
        onPointerDown={block ? tap.onPointerDown : undefined}
      >
        <Popover
          open={editing}
          onOpenChange={(open) => {
            if (open) setEditing(true);
            else closeEditor();
          }}
        >
          <PopoverAnchor asChild>
            <span
              ref={ref as React.RefObject<HTMLSpanElement>}
              role="math"
              aria-label={latex}
              title={latex}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                if (hostRef.current.session.readOnly) return;
                if (!block) {
                  setEditing(true);
                  return;
                }
                const decision = tap.decision("math");
                if (decision === "select") tap.select();
                else setEditing(true);
              }}
            />
          </PopoverAnchor>
          {block && selected && !editing && !hostRef.current.session.readOnly && (
            <button
              type="button"
              className="mica-math-edit-btn"
              aria-label={tr(lang, "编辑公式", "Edit formula")}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setEditing(true)}
            >
              {tr(lang, "编辑", "Edit")}
            </button>
          )}
          <PopoverContent
            align="center"
            side="bottom"
            sideOffset={8}
            className="mica-math-popover w-80"
            aria-label={tr(lang, "编辑公式", "Edit formula")}
            onCloseAutoFocus={(event) => event.preventDefault()}
          >
            <MotionIn>
              <MathEditor
                latex={latex}
                block={block}
                onSave={(next) => {
                  updateAttributes({ latex: next });
                  closeEditor();
                }}
                onCancel={closeEditor}
              />
            </MotionIn>
          </PopoverContent>
        </Popover>
      </NodeViewWrapper>
    );
  };
}
