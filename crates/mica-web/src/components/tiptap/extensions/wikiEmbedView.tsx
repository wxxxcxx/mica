import { File as FileIcon } from "lucide-react";
import { fileKindLabel, formatBytes } from "../missing";
import { useTapTracker } from "../tapmodel";
import { useReadOnlyTick } from "./readOnlyGuard";
import type { EditorHostRef } from "../host";
import { ImageTools, CaptionInput, EmbedResizeHandles } from "./imageTools";
import { IMAGE_EXT } from "./shared";
import { resolveAssetPath } from "@/lib/assetResolve";
import { tr } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { wikilinkClass } from "@/lib/homeEditorClasses";
import { useTranslation } from "@/app/preferences";
import type { Editor } from "@tiptap/core";
import { NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react";
import { useEffect, useRef, useState } from "react";

export function WikiEmbedView({ node, hostRef, updateAttributes, selected, editor, getPos }: ReactNodeViewProps & { hostRef: EditorHostRef }) {
  useReadOnlyTick(editor);
  const host = hostRef.current;
  const target = String(node.attrs.target ?? "");
  const caption = String(node.attrs.caption ?? "");
  const width = node.attrs.width as number | null;
  const height = node.attrs.height as number | null;
  const [editingCaption, setEditingCaption] = useState(false);
  const tap = useTapTracker(editor, getPos);
  if (IMAGE_EXT.test(target)) {
    return (
      <NodeViewWrapper
        as="span"
        className="mica-embed-image"
        data-selected={selected || undefined}
        onPointerDown={tap.onPointerDown}
        onMouseDown={tap.onMouseDown}
        onClick={(event: React.MouseEvent<HTMLElement>) => {
          if (host.session.readOnly) return;
          // Tool buttons / resize handles / caption input are their
          // own entries; the tap model only governs the image body.
          if ((event.target as HTMLElement).closest(".mica-image-tools, .mica-resize-handle, input")) return;
          const decision = tap.decision("image");
          if (decision === "select") tap.select();
          else if (decision === "edit") setEditingCaption(true);
        }}
      >
        <span
          className={height ? "mica-embed-frame has-height" : "mica-embed-frame"}
          style={
            width
              ? { width: `${width}px`, ...(height ? { height: `${height}px` } : {}) }
              : undefined
          }
        >
          <img src={host.vault.resolveAssetUrl(target)} alt={caption || target} draggable={false} />
          <EmbedResizeHandles
            width={width}
            onResize={(next) => updateAttributes({ width: next, height: null })}
          />
          <ImageTools
            host={host}
            editor={editor}
            src={target}
            onCaption={() => setEditingCaption(true)}
            onReplace={(path) => updateAttributes({ target: path })}
          />
        </span>
        {editingCaption ? (
          <CaptionInput
            value={caption}
            onSave={(next) => { updateAttributes({ caption: next }); setEditingCaption(false); }}
            onCancel={() => setEditingCaption(false)}
          />
        ) : (
          caption && <span className="mica-embed-caption">{caption}</span>
        )}
      </NodeViewWrapper>
    );
  }
  return (
    <WikiEmbedMedia node={node} hostRef={hostRef} editor={editor} getPos={getPos} selected={selected} />
  );
}

/** Side handles that write the Obsidian `|width` convention. Overlay only:
 *  they never affect layout (size-stability constraint). */

function WikiEmbedMedia({
  node,
  hostRef,
  editor,
  getPos,
  selected,
}: {
  node: ReactNodeViewProps["node"];
  hostRef: EditorHostRef;
  editor: Editor;
  getPos: ReactNodeViewProps["getPos"];
  selected: boolean;
}) {
  useReadOnlyTick(editor);
  const host = hostRef.current;
  const { lang } = useTranslation();
  const target = String(node.attrs.target ?? "");
  const label = String(node.attrs.alias || target);
  const [preview, setPreview] = useState<string | null>(null);
  const tap = useTapTracker(editor, getPos);
  const mediaRef = useRef<HTMLVideoElement | HTMLAudioElement | null>(null);
  const isMedia = /\.(pdf|mp4|webm|mov|mp3|wav|ogg|m4a)$/i.test(target);
  const isNote = !isMedia && !/\.[a-z0-9]+$/i.test(target);
  useEffect(() => {
    if (!isNote) return;
    let cancelled = false;
    void host.vault.loadNotePreview(target).then((text) => {
      if (!cancelled) setPreview(text);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, isNote]);
  if (isMedia) {
    const isPdf = /\.pdf$/i.test(target);
    const isVideo = /\.(mp4|webm|mov)$/i.test(target);
    // Second-stage action: PDF opens in a new tab; video/audio
    // toggles playback. Native controls remain the primary entry
    // once selected (the shield below lifts), this covers the
    // caption tap and the PDF open button.
    const runMediaAction = () => {
      if (isPdf) {
        window.open(host.vault.resolveAssetUrl(target), "_blank", "noopener,noreferrer");
        return;
      }
      const media = mediaRef.current;
      if (!media) return;
      if (media.paused) void media.play().catch(() => undefined);
      else media.pause();
    };
    return (
      <NodeViewWrapper
        as="span"
        className="mica-embed-media"
        data-selected={selected || undefined}
        onPointerDown={tap.onPointerDown}
        onMouseDown={tap.onMouseDown}
        onClick={(event: React.MouseEvent<HTMLElement>) => {
          if ((event.target as HTMLElement).closest(".mica-embed-action")) return;
          const decision = tap.decision("mediaEmbed");
          if (decision === "select") {
            event.preventDefault();
            tap.select();
          } else if (decision === "edit") {
            // Taps on the media element itself belong to its
            // native controls / the PDF viewer; only the caption
            // (and wrapper surface) is the second-tap action.
            if ((event.target as HTMLElement).closest("video, audio, iframe")) return;
            runMediaAction();
          }
          // Desktop ("default"): controls and PDF viewer work
          // immediately, ProseMirror selects the atom as before.
        }}
      >
        {isPdf ? (
          <iframe src={host.vault.resolveAssetUrl(target)} title={label} className="mica-embed-pdf" />
        ) : isVideo ? (
          <video
            ref={(el) => { mediaRef.current = el; }}
            src={host.vault.resolveAssetUrl(target)}
            controls
            className="mica-embed-video"
          />
        ) : (
          <audio ref={(el) => { mediaRef.current = el; }} src={host.vault.resolveAssetUrl(target)} controls />
        )}
        <span className="mica-embed-caption">{label}</span>
        {/* Touch shield: while unselected it covers the media
            (controls and the PDF iframe, whose taps never reach
            this document) so the first tap selects the block
            instead of playing/opening. On selection CSS drops its
            pointer-events, handing the surface to the native
            controls; it stays mounted because unmounting it in
            the click handler would detach the click target and
            the tap model's document-level outside-click clear
            would read the tap as outside the editor. CSS also
            keeps it inert for fine pointers, so desktop is
            unchanged. A span, not a button, so long-press drag
            still arms. */}
        <span className="mica-embed-shield" aria-hidden="true" />
        {selected && isPdf && (
          <button
            type="button"
            className="mica-embed-action"
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.stopPropagation();
              runMediaAction();
            }}
          >
            {tr(lang, "打开", "Open")}
          </button>
        )}
      </NodeViewWrapper>
    );
  }
  if (isNote && preview !== null) {
    return (
      <NodeViewWrapper
        as="span"
        className="mica-embed-note"
        data-selected={selected || undefined}
        onPointerDown={tap.onPointerDown}
        onMouseDown={tap.onMouseDown}
        onClick={() => {
          // Reading mode has no selection stage: tap opens the note.
          if (host.session.readOnly) {
            host.ui.openWiki(target, true);
            return;
          }
          // Touch: first tap selects the embed, second opens it.
          // Desktop keeps click-to-open on the head button below.
          const decision = tap.decision("noteEmbed");
          if (decision === "select") tap.select();
          else if (decision === "edit") host.ui.openWiki(target, true);
        }}
      >
        <button
          type="button"
          className="mica-embed-note-head"
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            if (host.session.readOnly) {
              event.stopPropagation();
              host.ui.openWiki(target, true);
            } else if (tap.touch) {
              event.stopPropagation();
              const decision = tap.decision("noteEmbed");
              if (decision === "select") tap.select();
              else if (decision === "edit") host.ui.openWiki(target, true);
            } else {
              host.ui.openWiki(target, true);
            }
          }}
        >
          {label}
        </button>
        <span className="mica-embed-note-body">{preview}</span>
      </NodeViewWrapper>
    );
  }
  if (/\.[a-z0-9]+$/i.test(target)) {
    // File block card (doc §10): attachment link rendered as a card;
    // Markdown stays the plain ![[file]] embed.
    const resolvedPath = resolveAssetPath(
      target,
      host.session.notePath,
      host.vault.attachments.map((entry) => entry.path),
    );
    const attachment = host.vault.attachments.find((entry) => entry.path === resolvedPath);
    return (
      <NodeViewWrapper
        as="span"
        className="mica-file-card-wrap"
        data-selected={selected || undefined}
        onPointerDown={tap.onPointerDown}
      >
        <a
          className="mica-file-card"
          href={host.vault.resolveAssetUrl(target)}
          download
          contentEditable={false}
          onMouseDown={(event) => {
            event.stopPropagation();
            tap.onMouseDown(event);
          }}
          onClick={(event) => {
            // Touch: first tap selects the attachment instead of
            // downloading it; second tap follows the download.
            // Reading mode downloads on the first tap.
            if (!host.session.readOnly && tap.decision("attachment") === "select") {
              event.preventDefault();
              tap.select();
            }
          }}
          title={target}
        >
          <span className="mica-file-card-icon" aria-hidden="true"><FileIcon className="size-5" /></span>
          <span className="mica-file-card-body">
            <span className="mica-file-card-name">{label}</span>
            <span className="mica-file-card-meta">
              {fileKindLabel(target)}
              {attachment ? ` · ${formatBytes(attachment.size)}` : ""}
            </span>
          </span>
        </a>
      </NodeViewWrapper>
    );
  }
  return (
    <NodeViewWrapper
      as="span"
      className="mica-embed-wrap"
      data-selected={selected || undefined}
      onPointerDown={tap.onPointerDown}
    >
      <button
        type="button"
        className={cn(wikilinkClass, "embed")}
        onMouseDown={(event) => {
          event.preventDefault();
          tap.onMouseDown(event);
        }}
        onClick={() => {
          // Same two-stage rule as the loaded preview: touch
          // first tap selects, second opens; desktop opens.
          const decision = tap.decision("noteEmbed");
          if (decision === "select") tap.select();
          else host.ui.openWiki(target, true);
        }}
      >
        {label}
      </button>
    </NodeViewWrapper>
  );
}

/**
 * Split an image embed's alias parts into caption + size.
 *
 * Approved syntax (Obsidian-compatible): `![[img|400]]` is width,
 * `![[img|图注|400]]` is caption + width, `![[img|400x300]]` is
 * width×height. A lone numeric part is therefore always a width,
 * which left a purely numeric caption ("2024") inexpressible: it was
 * silently reinterpreted as a 2024px width. The explicit terminator
 * `![[img|2024|]]` (trailing empty part) now means "caption, no
 * size", and rendering a numeric caption without a size emits that
 * form, so the caption survives the round-trip as a caption.
 */
