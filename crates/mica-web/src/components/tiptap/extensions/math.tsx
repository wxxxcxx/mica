import { Button } from "../../ui/button";
import { Popover, PopoverAnchor, PopoverContent } from "../../ui/popover";
import { Textarea } from "../../ui/textarea";
import { MotionIn } from "../official";
import { useTapTracker } from "../tapmodel";
import { useReadOnlyTick } from "./readOnlyGuard";
import type { EditorHostRef } from "../host";
import { tr } from "@/lib/i18n";
import { InputRule } from "@tiptap/core";
import { InlineMath, BlockMath } from "@tiptap/extension-mathematics";
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react";
import katex from "katex";
import { useEffect, useRef, useState } from "react";

// -------------------------------------------------------------------- math
function MathEditor({
  latex,
  block,
  hostRef,
  onSave,
  onCancel,
}: {
  latex: string;
  block: boolean;
  hostRef: EditorHostRef;
  onSave: (latex: string) => void;
  onCancel: () => void;
}) {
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
        aria-label={tr(hostRef.current.session.lang, "TeX 公式", "TeX formula")}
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
          {tr(hostRef.current.session.lang, "确定", "Done")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="transition-transform motion-safe:active:scale-95"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onCancel}
        >
          {tr(hostRef.current.session.lang, "取消", "Cancel")}
        </Button>
      </span>
    </div>
  );
}

function makeMathView(block: boolean, hostRef: EditorHostRef) {
  return function MathView({ node, updateAttributes, editor, getPos, selected }: ReactNodeViewProps) {
    useReadOnlyTick(editor);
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
              aria-label={tr(hostRef.current.session.lang, "编辑公式", "Edit formula")}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setEditing(true)}
            >
              {tr(hostRef.current.session.lang, "编辑", "Edit")}
            </button>
          )}
          <PopoverContent
            align="center"
            side="bottom"
            sideOffset={8}
            className="mica-math-popover w-80"
            aria-label={tr(hostRef.current.session.lang, "编辑公式", "Edit formula")}
            onCloseAutoFocus={(event) => event.preventDefault()}
          >
            <MotionIn>
              <MathEditor
                latex={latex}
                block={block}
                hostRef={hostRef}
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

/**
 * Inline-math input rule. The opening `$` may be glued to Chinese
 * text or CJK punctuation (`中文$x^2$`, `（$x$）`) exactly like the
 * completion triggers; ASCII word characters still block it so
 * `a$b$c` and prices stay literal.
 */
export const INLINE_MATH_INPUT_RE =
  /(?:^|[\s\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af，。、；：？！·…—「」『』《》〈〉“”‘’（）])\$([^\s$](?:[^$\n]*[^\s$])?)\$$/;

/**
 * A bare amount between dollar signs is a price, not a formula:
 * `价格$5和$10` must not turn `5和` into math when the second `$`
 * is typed. Formulas containing CJK need a TeX command (`\text{}`).
 */
export function isInlineMathLatex(latex: string): boolean {
  if (/^\d+(?:[.,]\d+)?$/.test(latex)) return false;
  if (/[\u3400-\u9fff\uf900-\ufaff]/.test(latex) && !latex.includes("\\")) return false;
  return true;
}

export function makeInlineMath(hostRef: EditorHostRef) {
  return InlineMath.extend({
    markdownTokenizer: {
      name: "inlineMath",
      level: "inline",
      start: (src: string) => src.indexOf("$"),
      tokenize(src: string) {
        const match = /^\$([^\s$](?:[^$\n]*[^\s$])?)\$(?!\$)/.exec(src);
        if (!match) return undefined;
        return { type: "inlineMath", raw: match[0], latex: match[1].trim() };
      },
    },
    // Mica convention: $…$ inline (stock input rule is $$…$$, Notion-style).
    addInputRules() {
      return [
        new InputRule({
          find: INLINE_MATH_INPUT_RE,
          handler: ({ state, range, match }) => {
            const latex = match[1];
            if (!isInlineMathLatex(latex)) return;
            const from = range.to - latex.length - 2;
            state.tr.replaceWith(from, range.to, this.type.create({ latex }));
          },
        }),
      ];
    },
    addNodeView() {
      return ReactNodeViewRenderer(makeMathView(false, hostRef));
    },
  });
}

export function makeBlockMath(hostRef: EditorHostRef) {
  return BlockMath.extend({
    // Mica convention: $$…$$ block (stock input rule is $$$…$$$).
    addInputRules() {
      return [
        new InputRule({
          find: /^\$\$([^$]+)\$\$$/,
          handler: ({ state, range, match }) => {
            const latex = match[1].trim();
            const $from = state.doc.resolve(range.from);
            const node = this.type.create({ latex });
            const replacement =
              $from.depth > 0 &&
              $from.parent.isTextblock &&
              range.from === $from.start() &&
              range.to === $from.end() &&
              $from.node(-1).canReplaceWith($from.index(-1), $from.indexAfter(-1), this.type)
                ? { from: $from.before(), to: $from.after() }
                : range;
            state.tr.replaceWith(replacement.from, replacement.to, node);
          },
        }),
      ];
    },
    addNodeView() {
      return ReactNodeViewRenderer(makeMathView(true, hostRef));
    },
  });
}
