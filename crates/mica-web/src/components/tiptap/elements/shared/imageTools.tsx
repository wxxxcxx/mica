// Image overlay tools shared by wiki-embed and Markdown images:
// caption / replace / download / full-screen, caption editor, resize handles.
import { Button } from "../../../ui/button";
import { Input } from "../../../ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../../ui/tooltip";
import type { EditorHost } from "../../host";
import { tr } from "@/lib/i18n";
import { useTranslation } from "@/app/preferences";
import type { Editor } from "@tiptap/core";
import { useEffect, useRef } from "react";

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
