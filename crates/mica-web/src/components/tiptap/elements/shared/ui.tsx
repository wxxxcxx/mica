// Shared UI for elements: image overlay tools, math NodeView/editor and
// the overlay re-render tick. Anything here is used by more than one
// element; element-specific UI lives in elements/<name>/ui.tsx.
import { useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import { NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react";
import katex from "katex";
import { Button } from "../../../ui/button";
import { Input } from "../../../ui/input";
import { Popover, PopoverAnchor, PopoverContent } from "../../../ui/popover";
import { Textarea } from "../../../ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../../ui/tooltip";
import { MotionIn } from "../../official";
import { useTapTracker } from "../../tapmodel";
import { useReadOnlyTick } from "../../readOnlyGuard";
import { currentListItem } from "../../blockops";
import type { EditorHost, EditorHostRef } from "../../host";
import { tr } from "@/lib/i18n";
import { useTranslation } from "@/app/preferences";

// Image overlay tools shared by wiki-embed and Markdown images:
// caption / replace / download / full-screen, caption editor, resize handles.

/** Caption / replace / download / full-screen tools shared by wiki-embed
 *  and Markdown images (replication doc §10). Overlay only. */
export function ImageTools({
  host,
  src,
  onCaption,
  onReplace,
  editor,
}: {
  host: EditorHost;
  src: string;
  onCaption: () => void;
  onReplace: (path: string) => void;
  editor: Editor;
}) {
  const { lang } = useTranslation();
  const fileRef = useRef<HTMLInputElement>(null);
  const tools: [string, () => void][] = host.session.readOnly
    ? [
        [
          tr(lang, "全屏", "Full screen"),
          () => window.open(host.vault.resolveAssetUrl(src), "_blank", "noopener,noreferrer"),
        ],
      ]
    : [
        [tr(lang, "图注", "Caption"), onCaption],
        [tr(lang, "替换", "Replace"), () => fileRef.current?.click()],
        [
          tr(lang, "全屏", "Full screen"),
          () => window.open(host.vault.resolveAssetUrl(src), "_blank", "noopener,noreferrer"),
        ],
      ];
  return (
    <span className="mica-image-tools" contentEditable={false}>
      {tools.map(([label, onClick]) => (
        <Tooltip key={label}>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              className="h-7 shadow-xs transition-transform motion-safe:active:scale-95"
              onMouseDown={(e) => e.preventDefault()}
              onClick={onClick}
            >
              {label}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={6}>{label}</TooltipContent>
        </Tooltip>
      ))}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button asChild variant="secondary" size="xs" className="h-7 shadow-xs transition-transform motion-safe:active:scale-95">
            <a href={host.vault.resolveAssetUrl(src)} download onMouseDown={(e) => e.stopPropagation()}>
              {tr(lang, "下载", "Download")}
            </a>
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={6}>
          {tr(lang, "下载", "Download")}
        </TooltipContent>
      </Tooltip>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        hidden
        aria-label={tr(lang, "替换图片", "Replace image")}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (!file) return;
          const notePath = host.session.notePath;
          void host.vault.uploadFiles([file]).then((paths) => {
            // Async upload: if the note changed meanwhile this editor
            // is destroyed and updateAttributes would target a stale
            // node; drop the replacement instead.
            if (!paths[0] || editor.isDestroyed) return;
            if (host.session.notePath !== notePath) return;
            onReplace(paths[0]);
          });
        }}
      />
    </span>
  );
}

export function CaptionInput({
  value,
  onSave,
  onCancel,
}: {
  value: string;
  onSave: (caption: string) => void;
  onCancel: () => void;
}) {
  const { lang } = useTranslation();
  // Escape must truly cancel: cancelling unmounts the input, and the
  // blur fired by that unmount would otherwise save the edited value
  // anyway. The settled flag also stops Enter's blur + a later blur
  // from saving twice.
  const settledRef = useRef(false);
  return (
    <Input
      autoFocus
      className="mica-caption-input h-8 text-center"
      defaultValue={value}
      aria-label={tr(lang, "图注", "Caption")}
      onBlur={(event) => {
        if (settledRef.current) return;
        settledRef.current = true;
        onSave(event.target.value.trim());
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") (event.target as HTMLInputElement).blur();
        if (event.key === "Escape") {
          settledRef.current = true;
          onCancel();
        }
        event.stopPropagation();
      }}
      onMouseDown={(event) => event.stopPropagation()}
    />
  );
}

export function EmbedResizeHandles({
  width,
  onResize,
}: {
  width: number | null;
  onResize: (width: number | null) => void;
}) {
  const cleanupRef = useRef<(() => void) | null>(null);
  // A drag that ends by unmounting (note switch, block delete) must not
  // leave window listeners behind.
  useEffect(() => () => cleanupRef.current?.(), []);
  const begin = (side: 1 | -1) => (event: React.PointerEvent) => {
    event.preventDefault();
    event.stopPropagation();
    cleanupRef.current?.();
    const frame = (event.currentTarget as HTMLElement).closest(
      ".mica-embed-frame",
    ) as HTMLElement | null;
    const startWidth = frame?.getBoundingClientRect().width ?? width ?? 320;
    const startX = event.clientX;
    let latest = Math.round(startWidth);
    const move = (moveEvent: PointerEvent) => {
      const delta = (moveEvent.clientX - startX) * side;
      latest = Math.min(2000, Math.max(48, Math.round(startWidth + delta)));
      // Preview only: writing attrs on every pointermove would spam
      // onChange/autosave and flood undo history. Commit on pointerup.
      if (frame) frame.style.width = `${latest}px`;
    };
    const cleanup = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      if (cleanupRef.current === cleanup) cleanupRef.current = null;
    };
    const up = () => {
      cleanup();
      onResize(latest);
    };
    const cancel = () => {
      cleanup();
      // Revert the preview; nothing was committed.
      if (frame) frame.style.width = width ? `${width}px` : "";
    };
    cleanupRef.current = cleanup;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
  };
  return (
    <>
      <span className="mica-resize-handle left" onPointerDown={begin(-1)} aria-hidden="true" />
      <span className="mica-resize-handle right" onPointerDown={begin(1)} aria-hidden="true" />
    </>
  );
}

// Shared NodeView and TeX editor for inline and block math.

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

// Re-render trigger for absolutely positioned overlays: fold triangles
// only react to doc/viewport/scroll changes, list tools only while the
// selection is inside a list item.

export function useEditorTick(editor: Editor, mode: "fold" | "list") {
  const [, setTick] = useState(0);
  useEffect(() => {
    let raf = 0;
    let wasActive = false;
    const update = () => setTick((value) => value + 1);
    const throttled = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        update();
      });
    };
    const onTransaction = ({
      transaction,
    }: {
      transaction: import("@tiptap/pm/state").Transaction;
    }) => {
      if (mode === "fold") {
        if (transaction.docChanged) update();
        return;
      }
      const active = currentListItem(editor) !== null;
      if (active || wasActive) update();
      wasActive = active;
    };
    editor.on("transaction", onTransaction);
    window.addEventListener("resize", throttled);
    if (mode === "fold") window.addEventListener("scroll", throttled, true);
    return () => {
      editor.off("transaction", onTransaction);
      window.removeEventListener("resize", throttled);
      window.removeEventListener("scroll", throttled, true);
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [editor, mode]);
}
