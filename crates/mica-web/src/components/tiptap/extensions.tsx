// Mica's custom Tiptap extensions, ported from experiments/tiptap-prototype
// (ADR 0019): WikiLink, WikiEmbed, Callout, MicaHardBreak, strict inline
// math, angle-bracket link/image destinations, #tag decorations, and
// [[ / ![[ / # completion via @tiptap/suggestion. Markdown tokenizer /
// parse / render hooks are the prototype's, unchanged in behaviour; the
// round-trip suite in tests/tiptap-roundtrip.test.ts pins them.
import {
  Extension,
  InputRule,
  Node,
  mergeAttributes,
  type Editor,
} from "@tiptap/core";
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, ReactRenderer, type ReactNodeViewProps } from "@tiptap/react";
import { HardBreak } from "@tiptap/extension-hard-break";
import { InlineMath, BlockMath } from "@tiptap/extension-mathematics";
import { Link } from "@tiptap/extension-link";
import { Image } from "@tiptap/extension-image";
import { Suggestion, exitSuggestion, type SuggestionProps } from "@tiptap/suggestion";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import katex from "katex";
import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type MutableRefObject } from "react";
import { encodePath } from "@/lib/api";
import { normalizeAssetTarget, resolveAssetPath } from "@/lib/assetResolve";
import { tr, type Lang } from "@/lib/i18n";
import { CALLOUT_STYLES, CALLOUT_TYPES, isRemoteUrl } from "@/lib/blockTools";
import { EmojiPicker } from "../EmojiPicker";
import {
  Bold,
  Code,
  ExternalLink,
  File as FileIcon,
  Highlighter,
  Italic,
  Strikethrough,
} from "lucide-react";
import {
  completionTrailingSpace,
  findTags,
  matchCompletion,
  type CompletionTrigger,
} from "./completion";
import { fileKindLabel, formatBytes, joinCalloutEmoji, splitCalloutEmoji } from "./missing";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import type { AttachmentInfo, NoteSummary } from "@/lib/types";
import type { JSONContent, MarkdownParseHelpers, MarkdownToken } from "@tiptap/core";
import { TaskItem } from "@tiptap/extension-task-item";
import { TaskList } from "@tiptap/extension-task-list";
import { BulletList } from "@tiptap/extension-bullet-list";
import { ListItem } from "@tiptap/extension-list-item";
import { OrderedList } from "@tiptap/extension-ordered-list";
import { Table } from "@tiptap/extension-table";
import { Paragraph } from "@tiptap/extension-paragraph";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { CommandEmpty, CommandGroup, CommandItem, CommandList, CommandShortcut } from "../ui/command";
import { Input } from "../ui/input";
import { Popover, PopoverAnchor, PopoverContent } from "../ui/popover";
import { Textarea } from "../ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";
import { MotionIn, SuggestionShell, usePointerSelect } from "./official";
import { useTapTracker } from "./tapmodel";

export type EditorCtx = {
  lang: Lang;
  /** Page-level reading mode: view-only, no document edits. */
  readOnly: boolean;
  notePath: string;
  templates: { name: string; description?: string }[];
  loadTemplateContent: (name: string) => Promise<string | null>;
  allNotes: NoteSummary[];
  attachments: AttachmentInfo[];
  onWiki: (target: string, embed: boolean) => void;
  onOpenTag: (tag: string) => void;
  isWikiResolved: (target: string) => boolean;
  wikiComplete: boolean;
  uploadFiles: (files: File[]) => Promise<string[]>;
  onToast: (text: string, tone?: "info" | "error" | "success") => void;
  /** Read-only excerpt of an embedded note; null when unresolvable. */
  loadNotePreview: (target: string) => Promise<string | null>;
};

export type CtxRef = MutableRefObject<EditorCtx>;

/** Meta flag for the external-reload replacement, the one document
 *  change allowed through the reading-mode guard. */
export const EXTERNAL_RELOAD_META = "micaExternalReload";

/** Meta flag on the transaction dispatched when reading mode flips,
 *  so NodeViews re-read ctx.readOnly (React node views do not
 *  re-render on a bare meta transaction). */
export const READONLY_TOGGLE_META = "micaReadOnlyToggle";

/** Re-render this NodeView when reading mode flips. */
export function useReadOnlyTick(editor: Editor) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const onTransaction = ({
      transaction,
    }: {
      transaction: import("@tiptap/pm/state").Transaction;
    }) => {
      if (transaction.getMeta(READONLY_TOGGLE_META)) setTick((v) => v + 1);
    };
    editor.on("transaction", onTransaction);
    return () => {
      editor.off("transaction", onTransaction);
    };
  }, [editor]);
}

/**
 * Reading-mode hard guard. `editor.setEditable(false)` stops typing,
 * but programmatic transactions (task checkbox, keymap commands,
 * NodeView updateAttributes, dialogs) still dispatch — so while
 * reading, every document-changing transaction is filtered out at
 * the plugin layer. Selection/meta transactions (fold, TOC jump)
 * pass; the external-reload replacement carries EXTERNAL_RELOAD_META.
 */
export function makeReadOnlyGuard(ctxRef: CtxRef) {
  return Extension.create({
    name: "micaReadOnlyGuard",
    addProseMirrorPlugins() {
      return [
        new Plugin({
          filterTransaction: (transaction) =>
            !ctxRef.current.readOnly ||
            !transaction.docChanged ||
            transaction.getMeta(EXTERNAL_RELOAD_META) === true,
        }),
      ];
    },
  });
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i;

/**
 * URL to display/download an embed target. With editor context, a
 * bare filename (`![[pic.png]]`, Obsidian style) or partial path is
 * resolved against the known attachments first; when that misses
 * (the file may live outside the attachments directory), the note
 * path rides along as `?from=` so the backend can rank same-basename
 * candidates across the whole vault, nearest directory first. The
 * Markdown target itself is never rewritten.
 */
export function assetUrl(target: string, ctx?: EditorCtx): string {
  if (isRemoteUrl(target)) return target;
  if (!ctx) return `/api/asset/${encodePath(target)}`;
  const normalized = normalizeAssetTarget(target, ctx.notePath);
  const resolved = resolveAssetPath(
    normalized,
    ctx.notePath,
    ctx.attachments.map((attachment) => attachment.path),
  );
  if (resolved) return `/api/asset/${encodePath(resolved)}`;
  return `/api/asset/${encodePath(normalized)}?from=${encodeURIComponent(ctx.notePath)}`;
}

function splitWikiInner(inner: string) {
  const parts = inner.split(/\\?\|/).map((part) => part.trim());
  const [targetPart, ...aliasParts] = parts;
  const hash = targetPart.indexOf("#");
  return {
    target: (hash === -1 ? targetPart : targetPart.slice(0, hash)).trim(),
    heading: hash === -1 ? null : targetPart.slice(hash + 1).trim() || null,
    aliasParts,
  };
}

function joinWiki(target: string, heading: string | null, aliasParts: string[]) {
  // Canonical form: `[[ 笔记 | 别名 ]]` and attrs built from a text
  // selection with edge spaces both serialise trimmed, so the next
  // parse reproduces the file byte-for-byte instead of drifting.
  // Empty alias parts are kept only when a later part is non-empty
  // or the caller uses a trailing empty part as the explicit
  // numeric-caption terminator (see parseWikiEmbedAlias).
  const cleanTarget = target.trim();
  const cleanHeading = heading?.trim() ? heading.trim() : null;
  const parts = aliasParts.map((part) => part.trim());
  while (parts.length > 1 && parts[parts.length - 1] === "" && parts[parts.length - 2] === "") {
    parts.pop();
  }
  const head = cleanHeading ? `${cleanTarget}#${cleanHeading}` : cleanTarget;
  return parts.length && !(parts.length === 1 && parts[0] === "")
    ? `${head}|${parts.join("|")}`
    : head;
}

// ---------------------------------------------------------------- WikiLink
function WikiLinkView({ node, ctxRef }: ReactNodeViewProps & { ctxRef: CtxRef }) {
  const ctx = ctxRef.current;
  const target = String(node.attrs.target ?? "");
  const label = String(node.attrs.alias || target);
  const unresolved = !ctx.isWikiResolved(target);
  return (
    <NodeViewWrapper as="span" className="mica-wikilink-wrap">
      <button
        type="button"
        className={unresolved ? "wikilink unresolved" : "wikilink"}
        title={unresolved ? target : undefined}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => ctx.onWiki(target, false)}
      >
        {label}
      </button>
    </NodeViewWrapper>
  );
}

export function makeWikiLink(ctxRef: CtxRef) {
  return Node.create({
    name: "wikiLink",
    group: "inline",
    inline: true,
    atom: true,
    priority: 1050,
    addAttributes() {
      return { target: { default: "" }, heading: { default: null }, alias: { default: null } };
    },
    parseHTML() {
      return [{ tag: 'a[data-type="wiki-link"]' }];
    },
    renderHTML({ node, HTMLAttributes }) {
      return [
        "a",
        mergeAttributes(HTMLAttributes, {
          "data-type": "wiki-link",
          "data-target": node.attrs.target,
          href: "#",
        }),
        String(node.attrs.alias || node.attrs.target),
      ];
    },
    addNodeView() {
      return ReactNodeViewRenderer((props) => <WikiLinkView {...props} ctxRef={ctxRef} />);
    },
    markdownTokenizer: {
      name: "wikiLink",
      level: "inline",
      start: (src: string) => src.indexOf("[["),
      tokenize(src: string) {
        const match = /^\[\[([^\]\n]+)\]\]/.exec(src);
        if (!match) return undefined;
        const { target, heading, aliasParts } = splitWikiInner(match[1]);
        if (!target) return undefined;
        return {
          type: "wikiLink",
          raw: match[0],
          target,
          heading,
          alias: aliasParts.length ? aliasParts.join("|") : null,
        };
      },
    },
    parseMarkdown(token: Record<string, unknown>) {
      return {
        type: "wikiLink",
        attrs: { target: token.target as string, heading: token.heading as string | null, alias: token.alias as string | null },
      };
    },
    renderMarkdown(node) {
      const { target, heading, alias } = node.attrs ?? {};
      return `[[${joinWiki(String(target ?? ""), (heading as string) ?? null, alias ? [String(alias)] : [])}]]`;
    },
  });
}

// --------------------------------------------------------------- WikiEmbed
/** Caption / replace / download / full-screen tools shared by wiki-embed
 *  and Markdown images (replication doc §10). Overlay only. */
function ImageTools({
  ctx,
  src,
  onCaption,
  onReplace,
  editor,
}: {
  ctx: EditorCtx;
  src: string;
  onCaption: () => void;
  onReplace: (path: string) => void;
  editor: Editor;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const tools: [string, () => void][] = ctx.readOnly
    ? [
        [
          tr(ctx.lang, "全屏", "Full screen"),
          () => window.open(assetUrl(src, ctx), "_blank", "noopener,noreferrer"),
        ],
      ]
    : [
        [tr(ctx.lang, "图注", "Caption"), onCaption],
        [tr(ctx.lang, "替换", "Replace"), () => fileRef.current?.click()],
        [
          tr(ctx.lang, "全屏", "Full screen"),
          () => window.open(assetUrl(src, ctx), "_blank", "noopener,noreferrer"),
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
            <a href={assetUrl(src, ctx)} download onMouseDown={(e) => e.stopPropagation()}>
              {tr(ctx.lang, "下载", "Download")}
            </a>
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={6}>
          {tr(ctx.lang, "下载", "Download")}
        </TooltipContent>
      </Tooltip>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        hidden
        aria-label={tr(ctx.lang, "替换图片", "Replace image")}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (!file) return;
          const notePath = ctx.notePath;
          void ctx.uploadFiles([file]).then((paths) => {
            // Async upload: if the note changed meanwhile this editor
            // is destroyed and updateAttributes would target a stale
            // node; drop the replacement instead.
            if (!paths[0] || editor.isDestroyed) return;
            if (ctx.notePath !== notePath) return;
            onReplace(paths[0]);
          });
        }}
      />
    </span>
  );
}

function CaptionInput({
  ctx,
  value,
  onSave,
  onCancel,
}: {
  ctx: EditorCtx;
  value: string;
  onSave: (caption: string) => void;
  onCancel: () => void;
}) {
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
      aria-label={tr(ctx.lang, "图注", "Caption")}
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

function WikiEmbedView({ node, ctxRef, updateAttributes, selected, editor, getPos }: ReactNodeViewProps & { ctxRef: CtxRef }) {
  useReadOnlyTick(editor);
  const ctx = ctxRef.current;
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
          if (ctx.readOnly) return;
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
          <img src={assetUrl(target, ctx)} alt={caption || target} draggable={false} />
          <EmbedResizeHandles
            width={width}
            onResize={(next) => updateAttributes({ width: next, height: null })}
          />
          <ImageTools
            ctx={ctx}
            editor={editor}
            src={target}
            onCaption={() => setEditingCaption(true)}
            onReplace={(path) => updateAttributes({ target: path })}
          />
        </span>
        {editingCaption ? (
          <CaptionInput
            ctx={ctx}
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
    <WikiEmbedMedia node={node} ctxRef={ctxRef} editor={editor} getPos={getPos} selected={selected} />
  );
}

/** Side handles that write the Obsidian `|width` convention. Overlay only:
 *  they never affect layout (size-stability constraint). */
function EmbedResizeHandles({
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

function WikiEmbedMedia({
  node,
  ctxRef,
  editor,
  getPos,
  selected,
}: {
  node: ReactNodeViewProps["node"];
  ctxRef: CtxRef;
  editor: Editor;
  getPos: ReactNodeViewProps["getPos"];
  selected: boolean;
}) {
  useReadOnlyTick(editor);
  const ctx = ctxRef.current;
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
    void ctx.loadNotePreview(target).then((text) => {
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
        window.open(assetUrl(target, ctx), "_blank", "noopener,noreferrer");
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
          <iframe src={assetUrl(target, ctx)} title={label} className="mica-embed-pdf" />
        ) : isVideo ? (
          <video
            ref={(el) => { mediaRef.current = el; }}
            src={assetUrl(target, ctx)}
            controls
            className="mica-embed-video"
          />
        ) : (
          <audio ref={(el) => { mediaRef.current = el; }} src={assetUrl(target, ctx)} controls />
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
            {tr(ctx.lang, "打开", "Open")}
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
          if (ctx.readOnly) {
            ctx.onWiki(target, true);
            return;
          }
          // Touch: first tap selects the embed, second opens it.
          // Desktop keeps click-to-open on the head button below.
          const decision = tap.decision("noteEmbed");
          if (decision === "select") tap.select();
          else if (decision === "edit") ctx.onWiki(target, true);
        }}
      >
        <button
          type="button"
          className="mica-embed-note-head"
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            if (ctx.readOnly) {
              event.stopPropagation();
              ctx.onWiki(target, true);
            } else if (tap.touch) {
              event.stopPropagation();
              const decision = tap.decision("noteEmbed");
              if (decision === "select") tap.select();
              else if (decision === "edit") ctx.onWiki(target, true);
            } else {
              ctx.onWiki(target, true);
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
      ctx.notePath,
      ctx.attachments.map((entry) => entry.path),
    );
    const attachment = ctx.attachments.find((entry) => entry.path === resolvedPath);
    return (
      <NodeViewWrapper
        as="span"
        className="mica-file-card-wrap"
        data-selected={selected || undefined}
        onPointerDown={tap.onPointerDown}
      >
        <a
          className="mica-file-card"
          href={assetUrl(target, ctx)}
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
            if (!ctx.readOnly && tap.decision("attachment") === "select") {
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
        className="wikilink embed"
        onMouseDown={(event) => {
          event.preventDefault();
          tap.onMouseDown(event);
        }}
        onClick={() => {
          // Same two-stage rule as the loaded preview: touch
          // first tap selects, second opens; desktop opens.
          const decision = tap.decision("noteEmbed");
          if (decision === "select") tap.select();
          else ctx.onWiki(target, true);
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
export function parseWikiEmbedAlias(aliasParts: string[]): {
  caption: string;
  width: number | null;
  height: number | null;
} {
  const parts = aliasParts.map((part) => part.trim());
  if (parts.length >= 2 && parts[parts.length - 1] === "") {
    return { caption: parts.slice(0, -1).join("|"), width: null, height: null };
  }
  const last = parts[parts.length - 1] ?? "";
  const size = /^(\d{2,4})(?:x(\d{2,4}))?$/.exec(last);
  if (size && parts.length >= 1 && last !== "") {
    return {
      caption: parts.slice(0, -1).join("|"),
      width: Number(size[1]),
      height: size[2] ? Number(size[2]) : null,
    };
  }
  return { caption: parts.join("|"), width: null, height: null };
}

/** Alias parts for an image embed, inverse of parseWikiEmbedAlias. */
export function wikiEmbedAliasParts(
  caption: string,
  width: number | null,
  height: number | null,
): string[] {
  const cleanCaption = caption.trim();
  const parts: string[] = [];
  if (cleanCaption) parts.push(cleanCaption);
  if (width) {
    parts.push(height ? `${width}x${height}` : String(width));
  } else if (/^\d+$/.test(cleanCaption)) {
    // Numeric caption with no size needs the explicit terminator,
    // otherwise the next parse reads it back as a width.
    parts.push("");
  }
  return parts;
}

export function makeWikiEmbed(ctxRef: CtxRef) {
  return Node.create({
    name: "wikiEmbed",
    group: "inline",
    inline: true,
    atom: true,
    priority: 1100,
    addAttributes() {
      return {
        target: { default: "" },
        heading: { default: null },
        alias: { default: null },
        caption: { default: "" },
        width: { default: null },
        height: { default: null },
      };
    },
    parseHTML() {
      return [{ tag: '[data-type="wiki-embed"]' }];
    },
    renderHTML({ node, HTMLAttributes }) {
      const { target, caption, width, height } = node.attrs;
      if (IMAGE_EXT.test(String(target))) {
        return [
          "img",
          mergeAttributes(HTMLAttributes, {
            "data-type": "wiki-embed",
            src: target,
            alt: caption || target,
            ...(width ? { width } : {}),
            ...(height ? { height } : {}),
          }),
        ];
      }
      return [
        "span",
        mergeAttributes(HTMLAttributes, { "data-type": "wiki-embed", "data-target": target }),
        String(node.attrs.alias || target),
      ];
    },
    addNodeView() {
      return ReactNodeViewRenderer((props) => <WikiEmbedView {...props} ctxRef={ctxRef} />);
    },
    markdownTokenizer: {
      name: "wikiEmbed",
      level: "inline",
      start: (src: string) => src.indexOf("![["),
      tokenize(src: string) {
        const match = /^!\[\[([^\]\n]+)\]\]/.exec(src);
        if (!match) return undefined;
        const { target, heading, aliasParts } = splitWikiInner(match[1]);
        if (!target) return undefined;
        let alias: string | null = null;
        let caption = "";
        let width: number | null = null;
        let height: number | null = null;
        if (IMAGE_EXT.test(target)) {
          ({ caption, width, height } = parseWikiEmbedAlias(aliasParts));
        } else {
          alias = aliasParts.length ? aliasParts.join("|") : null;
        }
        return { type: "wikiEmbed", raw: match[0], target, heading, alias, caption, width, height };
      },
    },
    parseMarkdown(token: Record<string, unknown>) {
      return {
        type: "wikiEmbed",
        attrs: {
          target: token.target,
          heading: token.heading,
          alias: token.alias,
          caption: token.caption,
          width: token.width,
          height: token.height ?? null,
        },
      };
    },
    renderMarkdown(node) {
      const { target, heading, alias, caption, width, height } = node.attrs ?? {};
      if (IMAGE_EXT.test(String(target ?? ""))) {
        const parts = wikiEmbedAliasParts(
          String(caption ?? ""),
          width ? Number(width) : null,
          height ? Number(height) : null,
        );
        return `![[${joinWiki(String(target), (heading as string) ?? null, parts)}]]`;
      }
      return `![[${joinWiki(String(target ?? ""), (heading as string) ?? null, alias ? [String(alias)] : [])}]]`;
    },
  });
}

// ----------------------------------------------------------------- Callout
function CalloutView({ node, updateAttributes, ctxRef, editor }: ReactNodeViewProps & { ctxRef: CtxRef }) {
  useReadOnlyTick(editor);
  const ctx = ctxRef.current;
  const kind = String(node.attrs.kind ?? "NOTE").toLowerCase();
  const emoji = String(node.attrs.emoji ?? "");
  const [menuOpen, setMenuOpen] = useState(false);
  // Title edits stay local and commit on blur / after a typing pause.
  // Committing every keystroke as a transaction broke IME composition
  // (the controlled value round-tripped through ProseMirror) and made
  // each character its own undo step.
  const attrTitle = String(node.attrs.title ?? "");
  const [title, setTitle] = useState(attrTitle);
  const titleRef = useRef(title);
  titleRef.current = title;
  const composingRef = useRef(false);
  const focusedRef = useRef(false);
  const commitTimerRef = useRef<number | null>(null);
  const commitTitle = () => {
    if (commitTimerRef.current !== null) {
      window.clearTimeout(commitTimerRef.current);
      commitTimerRef.current = null;
    }
    if (composingRef.current || editor.isDestroyed) return;
    if (titleRef.current !== attrTitle) {
      updateAttributes({ title: titleRef.current, inlineBody: false });
    }
  };
  const commitRef = useRef(commitTitle);
  commitRef.current = commitTitle;
  // External title change (undo, reload) syncs in when not editing.
  useEffect(() => {
    if (!focusedRef.current && !composingRef.current) setTitle(attrTitle);
  }, [attrTitle]);
  // Flush a pending title on unmount (note switch) if still possible.
  useEffect(
    () => () => {
      if (commitTimerRef.current !== null) {
        window.clearTimeout(commitTimerRef.current);
        commitTimerRef.current = null;
        commitRef.current();
      }
    },
    [],
  );
  const style = CALLOUT_STYLES[kind] ?? { icon: "💡", tone: "note", zh: kind, en: kind };
  // The title is a plain attribute edited through an <input>, outside
  // the ProseMirror selection, so the bubble menu can never see a title
  // selection. It gets its own floating format menu; marks are written
  // as Markdown delimiters into the title, which is exactly how the
  // callout header serialises (`> [!NOTE] **Title**`).
  const titleInputRef = useRef<HTMLInputElement>(null);
  const [titleSelection, setTitleSelection] = useState<{ start: number; end: number } | null>(null);
  const wrapTitleSelection = (marker: string) => {
    const selection = titleSelection;
    if (!selection || selection.start === selection.end) return;
    const { start, end } = selection;
    const selected = title.slice(start, end);
    let next: string;
    let nextStart: number;
    let nextEnd: number;
    if (selected.length > marker.length * 2 && selected.startsWith(marker) && selected.endsWith(marker)) {
      next = title.slice(0, start) + selected.slice(marker.length, -marker.length) + title.slice(end);
      nextStart = start;
      nextEnd = end - marker.length * 2;
    } else if (
      title.slice(start - marker.length, start) === marker &&
      title.slice(end, end + marker.length) === marker
    ) {
      next = title.slice(0, start - marker.length) + selected + title.slice(end + marker.length);
      nextStart = start - marker.length;
      nextEnd = end - marker.length;
    } else {
      next = `${title.slice(0, start)}${marker}${selected}${marker}${title.slice(end)}`;
      nextStart = start + marker.length;
      nextEnd = end + marker.length;
    }
    setTitle(next);
    titleRef.current = next;
    updateAttributes({ title: next, inlineBody: false });
    setTitleSelection({ start: nextStart, end: nextEnd });
    requestAnimationFrame(() => {
      titleInputRef.current?.focus();
      titleInputRef.current?.setSelectionRange(nextStart, nextEnd);
    });
  };
  const titleFormatButton = (label: string, marker: string, icon: React.ReactNode) => (
    <Tooltip key={marker}>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="size-8 transition-transform motion-safe:active:scale-90"
          aria-label={label}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => wrapTitleSelection(marker)}
        >
          {icon}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={6}>{label}</TooltipContent>
    </Tooltip>
  );
  return (
    <NodeViewWrapper className={`callout callout-${style.tone} mica-callout`}>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="ci callout-icon-btn transition-transform motion-safe:active:scale-90"
                contentEditable={false}
                disabled={ctx.readOnly}
                aria-label={tr(ctx.lang, "切换 Callout 类型 / 图标", "Change callout type / icon")}
              >
                {emoji || style.icon}
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={6}>
            {tr(ctx.lang, "切换 Callout 类型 / 图标", "Change callout type / icon")}
          </TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="start" className="mica-callout-menu">
          {CALLOUT_TYPES.map((type) => (
            <DropdownMenuItem
              key={type}
              disabled={type === kind}
              onSelect={() => updateAttributes({ kind: type })}
            >
              <span aria-hidden="true">{CALLOUT_STYLES[type].icon}</span>
              <span>{tr(ctx.lang, CALLOUT_STYLES[type].zh, CALLOUT_STYLES[type].en)}</span>
              <span className="callout-type-id">{type}</span>
            </DropdownMenuItem>
          ))}
          <div className="mica-callout-emoji" onKeyDown={(event) => event.stopPropagation()}>
            <EmojiPicker
              lang={ctx.lang}
              value={emoji}
              onPick={(picked) => { updateAttributes({ emoji: picked }); setMenuOpen(false); }}
              onRemove={() => { updateAttributes({ emoji: "" }); setMenuOpen(false); }}
            />
          </div>
        </DropdownMenuContent>
      </DropdownMenu>
      <div className="callout-content">
        <div className="mica-callout-title-wrap">
          {titleSelection && titleSelection.start !== titleSelection.end && (
            <div className="mica-callout-title-menu" role="toolbar" aria-label={tr(ctx.lang, "标题格式", "Title format")}>
              {titleFormatButton(tr(ctx.lang, "加粗", "Bold"), "**", <Bold className="size-4" />)}
              {titleFormatButton(tr(ctx.lang, "斜体", "Italic"), "*", <Italic className="size-4" />)}
              {titleFormatButton(tr(ctx.lang, "删除线", "Strikethrough"), "~~", <Strikethrough className="size-4" />)}
              {titleFormatButton(tr(ctx.lang, "高亮", "Highlight"), "==", <Highlighter className="size-4" />)}
              {titleFormatButton(tr(ctx.lang, "行内代码", "Inline code"), "`", <Code className="size-4" />)}
            </div>
          )}
          <Input
            ref={titleInputRef}
            className="mica-callout-title h-auto border-0 px-0 shadow-none focus-visible:ring-0 dark:bg-transparent"
            contentEditable={false}
            readOnly={ctx.readOnly}
            value={title}
            placeholder={tr(ctx.lang, style.zh, style.en)}
            aria-label={tr(ctx.lang, "Callout 标题", "Callout title")}
            onChange={(event) => {
              setTitle(event.target.value);
              if (composingRef.current) return;
              if (commitTimerRef.current !== null) window.clearTimeout(commitTimerRef.current);
              commitTimerRef.current = window.setTimeout(() => {
                commitTimerRef.current = null;
                commitRef.current();
              }, 500);
            }}
            onCompositionStart={() => {
              composingRef.current = true;
              if (commitTimerRef.current !== null) {
                window.clearTimeout(commitTimerRef.current);
                commitTimerRef.current = null;
              }
            }}
            onCompositionEnd={(event) => {
              composingRef.current = false;
              setTitle(event.currentTarget.value);
              titleRef.current = event.currentTarget.value;
              commitTimerRef.current = window.setTimeout(() => {
                commitTimerRef.current = null;
                commitRef.current();
              }, 500);
            }}
            onSelect={(event) => {
              const input = event.currentTarget;
              setTitleSelection({ start: input.selectionStart ?? 0, end: input.selectionEnd ?? 0 });
            }}
            onFocus={() => { focusedRef.current = true; }}
            onBlur={() => {
              focusedRef.current = false;
              setTitleSelection(null);
              commitTitle();
            }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
            onKeyUp={(event) => event.stopPropagation()}
          />
        </div>
        <NodeViewContent className="mica-callout-body" />
      </div>
    </NodeViewWrapper>
  );
}

export function makeCallout(ctxRef: CtxRef) {
  return Node.create({
    name: "callout",
    group: "block",
    content: "block+",
    defining: true,
    priority: 1000,
    addAttributes() {
      return {
        kind: { default: "NOTE" },
        title: { default: "" },
        inlineBody: { default: false },
        emoji: { default: "" },
      };
    },
    parseHTML() {
      return [{ tag: 'div[data-type="callout"]' }];
    },
    renderHTML({ node, HTMLAttributes }) {
      return [
        "div",
        mergeAttributes(HTMLAttributes, {
          "data-type": "callout",
          "data-kind": String(node.attrs.kind).toLowerCase(),
        }),
        0,
      ];
    },
    addNodeView() {
      return ReactNodeViewRenderer((props) => <CalloutView {...props} ctxRef={ctxRef} />);
    },
    markdownTokenizer: {
      name: "callout",
      level: "block",
      start: (src: string) => src.search(/^>[ \t]?\[![A-Za-z][\w-]*\]/m),
      tokenize(src, _tokens, lexer) {
        const match = /^>[ \t]?\[!([A-Za-z][\w-]*)\][ \t]*([^\n]*)(?:\n((?:>[^\n]*(?:\n|$))*))?/.exec(src);
        if (!match) return undefined;
        const kind = match[1];
        const { emoji, rest } = splitCalloutEmoji(match[2].trim());
        const bodyRaw = (match[3] ?? "")
          .split("\n")
          .map((line) => line.replace(/^>[ \t]?/, ""))
          .join("\n")
          .replace(/\n+$/, "");
        const hasBody = bodyRaw.trim().length > 0;
        const title = hasBody ? rest : "";
        const body = hasBody ? bodyRaw : rest;
        const inlineBody = !hasBody && rest.length > 0;
        return {
          type: "callout",
          raw: match[0].replace(/\n$/, ""),
          kind,
          title,
          emoji,
          inlineBody,
          tokens: body ? lexer.blockTokens(`${body}\n`) : [],
        };
      },
    },
    parseMarkdown(token, helpers) {
      const content = helpers.parseChildren(token.tokens ?? []);
      return {
        type: "callout",
        attrs: { kind: token.kind, title: token.title, emoji: token.emoji ?? "", inlineBody: token.inlineBody },
        content: content.length ? content : [{ type: "paragraph" }],
      };
    },
    renderMarkdown(node, helpers) {
      const { kind, title, inlineBody, emoji } = node.attrs ?? {};
      const body = helpers.renderChildren(node.content ?? [], "\n\n").replace(/\n+$/, "");
      const singleLine =
        inlineBody &&
        !title &&
        (node.content ?? []).length === 1 &&
        node.content?.[0].type === "paragraph" &&
        !body.includes("\n");
      if (singleLine) {
        const head = joinCalloutEmoji(String(emoji ?? ""), body);
        return `> [!${kind}]${head ? ` ${head}` : ""}`;
      }
      const head = joinCalloutEmoji(String(emoji ?? ""), String(title ?? ""));
      const header = `> [!${kind}]${head ? ` ${head}` : ""}`;
      if (!body) return header;
      const quoted = body
        .split("\n")
        .map((line) => (line ? `> ${line}` : ">"))
        .join("\n");
      return `${header}\n${quoted}`;
    },
  });
}

// ---------------------------------------------------------------- task item
/** Official shadcn Checkbox in a NodeView; checked text gets a
 *  strikethrough + muted colour (transition only, layout unchanged). */
function TaskItemView({ node, updateAttributes, ctxRef, editor }: ReactNodeViewProps & { ctxRef: CtxRef }) {
  useReadOnlyTick(editor);
  const checked = Boolean(node.attrs.checked);
  return (
    <NodeViewWrapper
      as="li"
      data-type="taskItem"
      data-checked={checked}
      className="mica-task-item"
    >
      <span className="mica-task-check" contentEditable={false}>
        <Checkbox
          checked={checked}
          disabled={ctxRef.current.readOnly}
          aria-label={tr(ctxRef.current.lang, checked ? "标记为未完成" : "标记为已完成", checked ? "Mark as not done" : "Mark as done")}
          className="transition-transform motion-safe:active:scale-90"
          onMouseDown={(event) => event.preventDefault()}
          onCheckedChange={(value) => updateAttributes({ checked: value === true })}
        />
      </span>
      <NodeViewContent
        as="div"
        className="mica-task-content"
        data-checked={checked || undefined}
      />
    </NodeViewWrapper>
  );
}

export function makeTaskItem(ctxRef: CtxRef) {
  return TaskItem.extend({
    addNodeView() {
      return ReactNodeViewRenderer((props) => <TaskItemView {...props} ctxRef={ctxRef} />);
    },
    parseMarkdown(token, helpers) {
      // Block atoms (link card / TOC) nested under a task item demote
      // to an inline paragraph, same as in plain list items below.
      const nested = token.nestedTokens as MarkdownToken[] | undefined;
      return (
        this.parent?.(
          nested ? { ...token, nestedTokens: demoteBlockAtoms(nested, helpers) } : token,
          helpers,
        ) ?? []
      );
    },
    renderMarkdown(node, helpers, ctx) {
      return stripBlankLineIndent(this.parent?.(node, helpers, ctx) ?? "");
    },
  });
}

// ------------------------------------------------------------ list fixes
// The block tokenizers for linkCard/tocBlock fire inside list items too
// (marked lexes item content as blocks), producing a block atom inside
// the item; the serializer then emits an empty first line plus an
// indented atom and the structure drifts looser on every save. The
// tokenizer API cannot see its context, so list item parsing demotes
// those tokens to a paragraph with the inline form instead: a lone
// link/URL/[[toc]] in a list item stays inline, top-level ones still
// become cards/TOC blocks.
function demoteBlockAtoms(
  tokens: MarkdownToken[],
  helpers: MarkdownParseHelpers,
): MarkdownToken[] {
  return tokens.map((token) => {
    if (token.type !== "linkCard" && token.type !== "tocBlock") return token;
    const raw = token.raw ?? "";
    return {
      type: "paragraph",
      raw,
      text: raw,
      tokens: helpers.tokenizeInline?.(raw) ?? [],
    };
  });
}

function isSingleEmptyParagraph(node: JSONContent): boolean {
  return (
    node.content?.length === 1 &&
    node.content[0].type === "paragraph" &&
    !node.content[0].content?.length
  );
}

/**
 * The stock list-item renderer joins non-paragraph children with a
 * single newline, so a horizontal rule inside an item is emitted as
 * `- a\n  ---`, which re-parses as a setext heading and the rule
 * disappears on the second save. Blank lines around the rule keep it
 * a rule inside the item.
 */
function blankLinesAroundRule(output: string): string {
  const lines = output.split("\n");
  const result: string[] = [];
  let fence: string | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fenceMatch = /^[ \t]*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch && (!fence || fenceMatch[1][0] === fence)) {
      fence = fence ? null : fenceMatch[1][0];
    }
    // A nested empty item (`  -`) needs the same treatment: tight
    // against the parent text it re-parses as a setext underline.
    const isRule = !fence && (/^[ ]*---[ ]*$/.test(line) || /^[ ]+-$/.test(line)) && i > 0;
    if (isRule && result[result.length - 1]?.trim()) result.push("");
    result.push(line);
    if (isRule && (i === lines.length - 1 || lines[i + 1].trim())) result.push("");
  }
  return result.join("\n");
}

/**
 * An empty paragraph inside a list item renders as an indented
 * spaces-only line (`- a\n\n  \n- b`): trailing whitespace in the
 * file, and each save re-derives it. Blank lines carry no indent
 * outside fenced code, where spaces are literal content.
 */
function stripBlankLineIndent(output: string): string {
  let fence: string | null = null;
  return output
    .split("\n")
    .map((line) => {
      const fenceMatch = /^[ \t]*(`{3,}|~{3,})/.exec(line);
      if (fenceMatch && (!fence || fenceMatch[1][0] === fence)) {
        fence = fence ? null : fenceMatch[1][0];
        return line;
      }
      return fence ? line : line.replace(/^[ \t]+$/, "");
    })
    .join("\n");
}

/**
 * The stock ordered-list renderer computes markers as
 * `(start || 1) - 1 + index`, so a list starting at 0 serialises
 * from 1. Renumber the rendered marker back down by one; when the
 * marker shrinks a digit (10. -> 9.) continuation lines lose the
 * extra indent column the wider marker imposed.
 */
function renumberZeroStartItem(output: string, index: number): string {
  const rendered = index + 1;
  const marker = `${rendered}.`;
  if (!output.startsWith(marker)) return output;
  const correct = `${index}.`;
  let result = correct + output.slice(marker.length);
  if (correct.length < marker.length) {
    result = result
      .split("\n")
      .map((line, lineIndex) =>
        lineIndex > 0 && line.startsWith(" ".repeat(marker.length + 1))
          ? line.slice(1)
          : line,
      )
      .join("\n");
  }
  return result;
}

export function makeListItem() {
  return ListItem.extend({
    parseMarkdown(token, helpers) {
      return (
        this.parent?.(
          { ...token, tokens: demoteBlockAtoms(token.tokens ?? [], helpers) },
          helpers,
        ) ?? []
      );
    },
    renderMarkdown(node, helpers, ctx) {
      let output = this.parent?.(node, helpers, ctx) ?? "";
      if (isSingleEmptyParagraph(node)) {
        // `- ` (trailing space) re-parses as a loose list and gains a
        // blank line on the next save; bare `-` is stable. The nested
        // form renders `- &nbsp;`, which re-parses as literal text.
        output = output.replace(/^- (?:&nbsp;)?$/, "-");
      }
      if (
        ctx?.parentType === "orderedList" &&
        (ctx.meta?.parentAttrs as { start?: number } | undefined)?.start === 0
      ) {
        output = renumberZeroStartItem(output, ctx.index ?? 0);
      }
      output = stripBlankLineIndent(blankLinesAroundRule(output));
      return output;
    },
  });
}

/**
 * An empty task item (`- [ ]` with nothing after the checkbox) is not
 * recognised as a task by marked or the task-list tokenizer (both
 * require whitespace after `]`), so it used to degrade to a bullet
 * item containing literal `[ ]` text — and poisoned the following
 * task item through the mixed-list split. Two wrappers fix it:
 * makeTaskList pads the checkbox line so the stock tokenizer accepts
 * it when the list starts with a task, and makeBulletList regroups
 * empty task items that reach it through a plain-first list.
 */
function emptyTaskChecked(item: MarkdownToken): boolean | null {
  const first = item.tokens?.[0];
  if (!first || (first.type !== "text" && first.type !== "paragraph")) return null;
  const match = /^\[([ xX])\]$/.exec((first.text ?? "").trim());
  return match ? match[1].toLowerCase() === "x" : null;
}

export function makeBulletList() {
  return BulletList.extend({
    parseMarkdown(token, helpers) {
      const items = token.items ?? [];
      if (!items.some((item) => emptyTaskChecked(item) !== null)) {
        return this.parent?.(token, helpers) ?? [];
      }
      const groups: { task: boolean; items: MarkdownToken[] }[] = [];
      for (const item of items) {
        const task = emptyTaskChecked(item) !== null;
        const last = groups[groups.length - 1];
        if (last && last.task === task) last.items.push(item);
        else groups.push({ task, items: [item] });
      }
      return groups.flatMap((group) => {
        if (!group.task) {
          const parsed = this.parent?.({ ...token, items: group.items }, helpers);
          return parsed ? [parsed as JSONContent] : [];
        }
        return [
          {
            type: "taskList",
            content: group.items.map((item) => ({
              type: "taskItem",
              attrs: { checked: emptyTaskChecked(item) ?? false },
              content: [
                { type: "paragraph", content: [] },
                ...helpers.parseChildren(
                  demoteBlockAtoms((item.tokens ?? []).slice(1), helpers),
                ),
              ],
            })),
          } as JSONContent,
        ];
      });
    },
  });
}

type StockTokenizer = {
  tokenize: (
    src: string,
    tokens: MarkdownToken[],
    lexer: Parameters<NonNullable<typeof TaskList.config.markdownTokenizer>["tokenize"]>[2],
  ) => MarkdownToken | undefined;
};
const stockTaskListTokenizer = (
  TaskList as unknown as { config: { markdownTokenizer: StockTokenizer } }
).config.markdownTokenizer;

/** Pad `- [ ]` at end of line to `- [ ] `, skipping fenced code. */
function padEmptyTaskLines(src: string): string {
  let fence: string | null = null;
  return src
    .split("\n")
    .map((line) => {
      const fenceMatch = /^[ \t]*(`{3,}|~{3,})/.exec(line);
      if (fenceMatch && (!fence || fenceMatch[1][0] === fence)) {
        fence = fence ? null : fenceMatch[1][0];
        return line;
      }
      if (fence) return line;
      return /^([ ]{0,4}[-+*][ \t]+\[[ xX]\])$/.test(line) ? `${line} ` : line;
    })
    .join("\n");
}

export function makeTaskList() {
  return TaskList.extend({
    markdownTokenizer: {
      name: "taskList",
      level: "block",
      // Report where the task line starts, after any blank lines:
      // returning 0 with a leading-\s* match swallowed the empty
      // paragraphs before a task list into its raw, and returning
      // -1 let marked's list tokenizer do the same. Blank lines
      // belong to the space token.
      start: (src: string) => {
        const match = /^(?:\n[ \t]*)*/.exec(src);
        const rest = src.slice(match?.[0].length ?? 0);
        return /^[ ]{0,3}[-+*][ \t]+\[[ xX]\](?:[ \t]+|[ \t]*\n|[ \t]*$)/.test(rest)
          ? (match?.[0].length ?? 0)
          : -1;
      },
      tokenize(src, tokens, lexer) {
        // Block extensions run before marked's space tokenizer, and
        // the stock task tokenizer's leading \s* would swallow the
        // blank lines before the list (and their empty paragraphs).
        // Hand them back as an explicit space token first.
        const leading = /^(?:\n[ \t]*)+/.exec(src);
        if (leading) {
          const rest = src.slice(leading[0].length);
          if (/^[ ]{0,3}[-+*][ \t]+\[[ xX]\]/.test(rest)) {
            return { type: "space", raw: leading[0] };
          }
        }
        const padded = padEmptyTaskLines(src);
        const result = stockTaskListTokenizer.tokenize(padded, tokens, lexer);
        if (!result) return result;
        // The stock tokenizer swallows the blank lines after the
        // list (or just the first newline of the gap) into its raw,
        // so the implicit-empty-paragraph logic undercounts them
        // and the gap shrinks on every save. Hand every trailing
        // newline back to the lexer as part of the space token.
        if (result.raw && padded.slice(result.raw.length).startsWith("\n")) {
          result.raw = result.raw.replace(/(?:\n[ \t]*)+$/, "");
        }
        if (padded === src) return result;
        // result.raw is measured in the padded source; marked advances
        // by raw.length in the original, so map the consumed length
        // back line by line (padded lines are one char longer).
        const rawLines = (result.raw ?? "").split("\n");
        const srcLines = src.split("\n");
        let consumed = 0;
        for (let i = 0; i < rawLines.length; i += 1) {
          const srcLine = srcLines[i] ?? "";
          consumed +=
            rawLines[i] === `${srcLine} ` ? srcLine.length : rawLines[i].length;
          if (i < rawLines.length - 1) consumed += 1;
        }
        result.raw = src.slice(0, consumed);
        return result;
      },
    },
    renderMarkdown(node, helpers, ctx) {
      // The stock renderer can leave trailing blank lines after the
      // last item; joined with the next block's separator they made
      // the gap shrink by one blank line on every save.
      return (this.parent?.(node, helpers, ctx) ?? "").replace(/\n+$/, "");
    },
  });
}

/**
 * Ordered lists starting at 0. The stock tokenizer and parser both
 * compute `start || 1`, so `0. zero` parsed as start 1 and the
 * dialog's 0 could never be written back. The raw first line still
 * carries the real marker, so parse recovers it from there; the
 * list-item renderer renumbers markers when start is 0.
 */
const stockOrderedListTokenizer = (
  OrderedList as unknown as { config: { markdownTokenizer: StockTokenizer } }
).config.markdownTokenizer;

export function makeOrderedList() {
  return OrderedList.extend({
    markdownTokenizer: {
      name: "orderedList",
      level: "block",
      start: () => -1,
      tokenize(src, tokens, lexer) {
        const result = stockOrderedListTokenizer.tokenize(src, tokens, lexer);
        if (!result) return result;
        // Same blank-line hand-back as the task list: trailing
        // newlines in the raw undercount the gap before the next
        // block (notably a following task list).
        if (result.raw && src.slice(result.raw.length).startsWith("\n")) {
          result.raw = result.raw.replace(/(?:\n[ \t]*)+$/, "");
        }
        return result;
      },
    },
    parseMarkdown(token, helpers) {
      const parsed = this.parent?.(token, helpers);
      const node = Array.isArray(parsed) ? parsed[0] : parsed;
      if (!node || typeof node !== "object") return parsed ?? [];
      const firstRaw = token.items?.[0]?.raw ?? token.raw ?? "";
      if (/^\s*0[.)][ \t]/.test(firstRaw) || /^\s*0[.)]$/.test(firstRaw.trim())) {
        return {
          ...node,
          attrs: { ...(node as JSONContent).attrs, start: 0 },
        } as JSONContent;
      }
      return parsed ?? [];
    },
    renderMarkdown(node, helpers, ctx) {
      return (this.parent?.(node, helpers, ctx) ?? "").replace(/\n+$/, "");
    },
  });
}

/**
 * The stock table renderer wraps its output in newlines; the block
 * joiner adds its own separator, so a table at the top gained a
 * leading blank line and two adjacent tables grew one more blank
 * line on every save. Trim to the table itself.
 */
export function makeTable() {
  return Table.extend({
    renderMarkdown(node, helpers, ctx) {
      return (this.parent?.(node, helpers, ctx) ?? "").replace(/^\n+/, "").replace(/\n+$/, "");
    },
  });
}

// ------------------------------------------------------------- hard break
export const MicaHardBreak = HardBreak.extend({
  markdownTokenizer: {
    name: "br",
    level: "inline",
    start: (src: string) => src.search(/<br\s*\/?>/i),
    tokenize(src: string) {
      const match = /^<br\s*\/?>/i.exec(src);
      if (!match) return undefined;
      return { type: "br", raw: match[0] };
    },
  },
});

// -------------------------------------------------------------------- math
function MathEditor({
  latex,
  block,
  ctxRef,
  onSave,
  onCancel,
}: {
  latex: string;
  block: boolean;
  ctxRef: CtxRef;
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
        aria-label={tr(ctxRef.current.lang, "TeX 公式", "TeX formula")}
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
          {tr(ctxRef.current.lang, "确定", "Done")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="transition-transform motion-safe:active:scale-95"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onCancel}
        >
          {tr(ctxRef.current.lang, "取消", "Cancel")}
        </Button>
      </span>
    </div>
  );
}

function makeMathView(block: boolean, ctxRef: CtxRef) {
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
                if (ctxRef.current.readOnly) return;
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
          {block && selected && !editing && !ctxRef.current.readOnly && (
            <button
              type="button"
              className="mica-math-edit-btn"
              aria-label={tr(ctxRef.current.lang, "编辑公式", "Edit formula")}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setEditing(true)}
            >
              {tr(ctxRef.current.lang, "编辑", "Edit")}
            </button>
          )}
          <PopoverContent
            align="center"
            side="bottom"
            sideOffset={8}
            className="mica-math-popover w-80"
            aria-label={tr(ctxRef.current.lang, "编辑公式", "Edit formula")}
            onCloseAutoFocus={(event) => event.preventDefault()}
          >
            <MotionIn>
              <MathEditor
                latex={latex}
                block={block}
                ctxRef={ctxRef}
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

export function makeInlineMath(ctxRef: CtxRef) {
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
      return ReactNodeViewRenderer(makeMathView(false, ctxRef));
    },
  });
}

export function makeBlockMath(ctxRef: CtxRef) {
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
      return ReactNodeViewRenderer(makeMathView(true, ctxRef));
    },
  });
}

// ------------------------------------------------------- link / image fixes
function angleDest(dest: string): string {
  return /[\s()]/.test(dest) ? `<${dest.replace(/>/g, "%3E")}>` : dest;
}

export const MicaLink = Link.extend({
  renderMarkdown(node, helpers) {
    const href = angleDest(String(node.attrs?.href ?? ""));
    const title = String(node.attrs?.title ?? "").replace(/["\\]/g, "\\$&");
    const text = helpers.renderChildren(node);
    return title ? `[${text}](${href} "${title}")` : `[${text}](${href})`;
  },
});

function MdImageView({
  node,
  selected,
  updateAttributes,
  ctxRef,
  editor,
  getPos,
}: ReactNodeViewProps & { ctxRef: CtxRef }) {
  useReadOnlyTick(editor);
  const ctx = ctxRef.current;
  const src = String(node.attrs.src ?? "");
  const alt = String(node.attrs.alt ?? "");
  const width = node.attrs.width ? Number(node.attrs.width) : null;
  const [editingCaption, setEditingCaption] = useState(false);
  const tap = useTapTracker(editor, getPos);
  return (
    <NodeViewWrapper
      as="span"
      className="mica-embed-image"
      data-selected={selected || undefined}
      onPointerDown={tap.onPointerDown}
      onMouseDown={tap.onMouseDown}
      onClick={(event: React.MouseEvent<HTMLElement>) => {
        if (ctx.readOnly) return;
        if ((event.target as HTMLElement).closest(".mica-image-tools, .mica-resize-handle, input")) return;
        const decision = tap.decision("image");
        if (decision === "select") tap.select();
        else if (decision === "edit") setEditingCaption(true);
      }}
    >
      <span className="mica-embed-frame" style={width ? { width: `${width}px` } : undefined}>
        <img src={assetUrl(src, ctx)} alt={alt} draggable={false} />
        <EmbedResizeHandles width={width} onResize={(next) => updateAttributes({ width: next })} />
        <ImageTools
          ctx={ctx}
          editor={editor}
          src={src}
          onCaption={() => setEditingCaption(true)}
          onReplace={(path) => updateAttributes({ src: path })}
        />
      </span>
      {editingCaption ? (
        <CaptionInput
          ctx={ctx}
          value={alt}
          onSave={(next) => { updateAttributes({ alt: next }); setEditingCaption(false); }}
          onCancel={() => setEditingCaption(false)}
        />
      ) : (
        alt && <span className="mica-embed-caption">{alt}</span>
      )}
    </NodeViewWrapper>
  );
}

export function makeMicaImage(ctxRef: CtxRef) {
  return Image.extend({
    addAttributes() {
      return {
        ...this.parent?.(),
        // Markdown width convention `![alt](src =400x)` (doc §10).
        width: {
          default: null,
          parseHTML: (element: HTMLElement) => {
            const value = element.getAttribute("width");
            return value ? Number(value) : null;
          },
          renderHTML: (attributes: Record<string, unknown>) =>
            attributes.width ? { width: attributes.width } : {},
        },
      };
    },
    addNodeView() {
      return ReactNodeViewRenderer((props) => <MdImageView {...props} ctxRef={ctxRef} />);
    },
    markdownTokenizer: {
      name: "image",
      level: "inline",
      start: (src: string) => src.indexOf("!["),
      tokenize(src: string) {
        const match =
          /^!\[([^\]]*)\]\((<[^>]+>|[^\s)]+)\s+=(\d{2,4})x(?:\s+"([^"]*)")?\)/.exec(src);
        if (!match) return undefined;
        return {
          type: "image",
          raw: match[0],
          text: match[1],
          href: match[2].replace(/^<|>$/g, ""),
          width: Number(match[3]),
          title: match[4] ?? null,
        };
      },
    },
    parseMarkdown(token, helpers) {
      const t = token as unknown as Record<string, unknown>;
      return helpers.createNode("image", {
        src: t.href as string,
        title: (t.title as string | null) ?? null,
        alt: (t.text as string) ?? "",
        width: (t.width as number | null) ?? null,
      });
    },
    renderMarkdown(node) {
      const src = angleDest(String(node.attrs?.src ?? ""));
      // Alt is free text from the caption input: an unescaped ] or \
      // would break out of the ![...] and corrupt the destination.
      const alt = String(node.attrs?.alt ?? "")
        .replace(/\\/g, "\\\\")
        .replace(/([\[\]])/g, "\\$1")
        .replace(/\n/g, " ");
      const title = String(node.attrs?.title ?? "").replace(/["\\]/g, "\\$&");
      const width = node.attrs?.width ? ` =${Number(node.attrs.width)}x` : "";
      return title ? `![${alt}](${src}${width} "${title}")` : `![${alt}](${src}${width})`;
    },
  });
}

// ---------------------------------------------------------------- link card
function LinkCardView({ node, updateAttributes, ctxRef, editor, getPos, selected }: ReactNodeViewProps & { ctxRef: CtxRef }) {
  useReadOnlyTick(editor);
  const ctx = ctxRef.current;
  const url = String(node.attrs.url ?? "");
  const title = String(node.attrs.title ?? "");
  const [editing, setEditing] = useState(!url);  let domain = url;
  try { domain = new URL(url).hostname.replace(/^www\./, ""); } catch { /* keep raw */ }
  const tap = useTapTracker(editor, getPos);
  return (
    <NodeViewWrapper
      className="mica-link-card-wrap"
      data-selected={selected || undefined}
      onPointerDown={tap.onPointerDown}
      onMouseDown={tap.onMouseDown}
      onClick={(event: React.MouseEvent<HTMLElement>) => {
        // Edit/open buttons and the edit inputs are their own
        // entries; the card body follows the tap model.
        if ((event.target as HTMLElement).closest("button, a, input")) return;
        if (ctx.readOnly) {
          if (url) window.open(url, "_blank", "noopener,noreferrer");
          return;
        }
        const decision = tap.decision("linkCard");
        if (decision === "select") tap.select();
        else if (decision === "edit") setEditing(true);
      }}
    >
      <span className="link-card" contentEditable={false}>
        <span className="link-card-avatar" aria-hidden="true">{(domain || "?").slice(0, 1).toUpperCase()}</span>
        <span className="link-card-body">
          <span className="link-card-title">{title || domain || tr(ctx.lang, "链接卡片", "Link card")}</span>
          <span className="link-card-domain">{domain || tr(ctx.lang, "粘贴链接地址", "Paste a link URL")}</span>        </span>
        <span className="mica-link-card-tools">
          {!ctx.readOnly && (
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => setEditing((v) => !v)}>
              {tr(ctx.lang, "编辑", "Edit")}
            </button>
          )}
          {url && (
            <a href={url} target="_blank" rel="noopener noreferrer" aria-label={tr(ctx.lang, "打开链接", "Open link")}>
              <ExternalLink className="size-4 link-card-open" aria-hidden="true" />
            </a>
          )}
        </span>
      </span>
      {editing && !ctx.readOnly && (
        <span className="mica-link-card-edit" contentEditable={false}>
          <input
            defaultValue={title}
            placeholder={tr(ctx.lang, "标题", "Title")}
            aria-label={tr(ctx.lang, "链接标题", "Link title")}
            onBlur={(e) => updateAttributes({ title: e.target.value.trim(), bare: false })}
            onKeyDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
          />
          <input
            defaultValue={url}
            autoFocus={!url}
            placeholder={tr(ctx.lang, "粘贴链接地址 https://…", "Paste link URL https://…")}            aria-label="URL"
            onBlur={(e) => { const v = e.target.value.trim(); if (/^https?:\/\//i.test(v)) { updateAttributes({ url: v }); setEditing(false); } }}
            onKeyDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
          />
        </span>
      )}
    </NodeViewWrapper>
  );
}

export function makeLinkCard(ctxRef: CtxRef) {
  return Node.create({
    name: "linkCard",
    group: "block",
    atom: true,
    priority: 900,
    addAttributes() {
      return { url: { default: "" }, title: { default: "" }, bare: { default: false } };
    },
    parseHTML() { return [{ tag: 'div[data-type="link-card"]' }]; },
    renderHTML({ node, HTMLAttributes }) {
      return ["div", mergeAttributes(HTMLAttributes, { "data-type": "link-card" }),
        String(node.attrs.title || node.attrs.url)];
    },
    addNodeView() {
      return ReactNodeViewRenderer((props) => <LinkCardView {...props} ctxRef={ctxRef} />);
    },
    markdownTokenizer: {
      name: "linkCard",
      level: "block",
      start: (src: string) => src.search(/^(?:\[[^\]\n]+\]\(https?:\/\/|https?:\/\/)/m),
      tokenize(src: string) {
        const link = /^\[([^\]\n*_`]+)\]\((https?:\/\/[^)\s]+)\)[ \t]*(?:\n|$)/.exec(src);
        if (link) {
          return { type: "linkCard", raw: link[0].replace(/\n$/, ""), title: link[1].trim(), url: link[2], bare: false };
        }
        const bare = /^(https?:\/\/[^\s]+)[ \t]*(?:\n|$)/.exec(src);
        if (bare) {
          return { type: "linkCard", raw: bare[0].replace(/\n$/, ""), title: "", url: bare[1], bare: true };
        }
        return undefined;
      },
    },
    parseMarkdown(token: Record<string, unknown>) {
      return { type: "linkCard", attrs: { url: token.url, title: token.title, bare: token.bare } };
    },
    renderMarkdown(node) {
      const { url, title, bare } = node.attrs ?? {};
      return bare || !title ? String(url ?? "") : `[${title}](${url})`;
    },
  });
}

// ---------------------------------------------------------------------- TOC
function TocView({ editor, ctxRef, getPos, selected }: ReactNodeViewProps & { ctxRef: CtxRef }) {
  const ctx = ctxRef.current;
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
      <div className="mica-toc-title">{tr(ctx.lang, "目录", "Table of contents")}</div>
      {headings.length === 0 ? (
        <div className="mica-toc-empty">{tr(ctx.lang, "暂无标题", "No headings yet")}</div>
      ) : headings.map((heading) => (
        <button
          key={heading.pos}
          type="button"
          className="mica-toc-item"
          style={{ paddingLeft: `${(heading.level - 1) * 16 + 6}px` }}
          onMouseDown={(event) => {
            event.preventDefault();
            if (!ctx.readOnly) tap.onMouseDown(event);
          }}
          onClick={(event) => {
            event.stopPropagation();
            if (!ctx.readOnly && tap.decision("toc") === "select") {
              tap.select();
              return;
            }
            if (!ctx.readOnly) {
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

export function makeToc(ctxRef: CtxRef) {
  return Node.create({
    name: "tocBlock",
    group: "block",
    atom: true,
    priority: 950,
    parseHTML() { return [{ tag: 'div[data-type="toc"]' }]; },
    renderHTML({ HTMLAttributes }) {
      return ["div", mergeAttributes(HTMLAttributes, { "data-type": "toc" }), "[[toc]]"];
    },
    addNodeView() {
      return ReactNodeViewRenderer((props) => <TocView {...props} ctxRef={ctxRef} />);
    },
    markdownTokenizer: {
      name: "tocBlock",
      level: "block",
      start: (src: string) => src.search(/^\[\[toc\]\][ \t]*$/m),
      tokenize(src: string) {
        const match = /^\[\[toc\]\][ \t]*(?:\n|$)/.exec(src);
        if (!match) return undefined;
        return { type: "tocBlock", raw: match[0].replace(/\n$/, "") };
      },
    },
    parseMarkdown() { return { type: "tocBlock" }; },
    renderMarkdown() { return "[[toc]]"; },
  });
}

// ------------------------------------------------------------ #tag styling
// Boundary rules live in ./completion (findTags): a tag glued to Chinese
// text (`中文#标签`) decorates exactly like one after a space.

type PmDoc = Editor["state"]["doc"];

/** Tag decorations inside [from, to) of the document. */
export function scanTagDecorations(doc: PmDoc, from: number, to: number): Decoration[] {
  const decorations: Decoration[] = [];
  doc.nodesBetween(from, to, (node, pos, parent) => {
    if (!node.isText || !node.text) return;
    if (parent?.type.name === "codeBlock" || parent?.type.name === "heading") return;
    if (node.marks.some((mark) => mark.type.name === "code" || mark.type.name === "link")) return;
    for (const range of findTags(node.text)) {
      decorations.push(
        Decoration.inline(pos + range.start, pos + range.end, {
          class: "inline-tag mica-tag",
          "data-tag": range.tag,
        }),
      );
    }
  });
  return decorations;
}

const tagDecorationKey = new PluginKey<DecorationSet>("micaTagDecoration");

export function makeTagDecoration(ctxRef: CtxRef) {
  return Extension.create({
    name: "micaTagDecoration",
    addProseMirrorPlugins() {
      return [
        new Plugin<DecorationSet>({
          key: tagDecorationKey,
          state: {
            // Full scan once at load; afterwards the set is mapped
            // through each transaction and only the changed ranges
            // (expanded to their text blocks, since a tag's boundary
            // depends on neighbouring text) are rescanned. Long
            // notes no longer pay a whole-document scan per keystroke.
            init: (_config, state) =>
              DecorationSet.create(
                state.doc,
                scanTagDecorations(state.doc, 0, state.doc.content.size),
              ),
            apply(tr, set) {
              if (!tr.docChanged) return set;
              let next = set.map(tr.mapping, tr.doc);
              const ranges: { from: number; to: number }[] = [];
              tr.mapping.maps.forEach((map) => {
                map.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
                  ranges.push({ from: newStart, to: newEnd });
                });
              });
              if (ranges.length === 0) return next;
              const expanded = ranges
                .map(({ from, to }) => {
                  const size = tr.doc.content.size;
                  const $from = tr.doc.resolve(Math.max(0, Math.min(from, size)));
                  const $to = tr.doc.resolve(Math.max(0, Math.min(to, size)));
                  return {
                    from: $from.depth > 0 ? $from.before($from.depth) : 0,
                    to: $to.depth > 0 ? $to.after($to.depth) : size,
                  };
                })
                .sort((a, b) => a.from - b.from);
              const merged: { from: number; to: number }[] = [];
              for (const range of expanded) {
                const last = merged[merged.length - 1];
                if (last && range.from <= last.to) last.to = Math.max(last.to, range.to);
                else merged.push({ ...range });
              }
              for (const range of merged) {
                next = next.remove(next.find(range.from, range.to));
                next = next.add(tr.doc, scanTagDecorations(tr.doc, range.from, range.to));
              }
              return next;
            },
          },
          props: {
            decorations(state) {
              return tagDecorationKey.getState(state);
            },
            handleClick: (_view, _pos, event) => {
              const el = (event.target as HTMLElement).closest?.("[data-tag]");
              if (!el) return false;
              ctxRef.current.onOpenTag(el.getAttribute("data-tag") ?? "");
              return true;
            },
          },
        }),
      ];
    },
  });
}

// -------------------------------------------------------------- completion
export type CompletionItem = {
  id: string;
  label: string;
  detail?: string;
  /** Inserted wikilink target; full path when the stem is ambiguous. */
  target?: string;
};

/**
 * Completion must not fire inside code blocks, math, or inline code.
 * Headings only ban the triggers that are literal there: `#` is a
 * heading marker and `/` would convert the heading, but `[[wiki]]` in
 * a heading is a real link and completes normally.
 */
export function completionAllowed(
  editor: Editor,
  pos: number,
  kind: "wiki" | "tag" | "slash" = "wiki",
): boolean {
  const $pos = editor.state.doc.resolve(pos);
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    const name = $pos.node(depth).type.name;
    if (name === "codeBlock" || name === "blockMath" || name === "inlineMath") return false;
    if (name === "heading" && kind !== "wiki") return false;
  }
  if ($pos.marks().some((mark) => mark.type.name === "code")) return false;
  const before = $pos.nodeBefore;
  if (before?.marks.some((mark) => mark.type.name === "code")) return false;
  return true;
}

/**
 * Suggestion matcher with Chinese-aware prefixes (see ./completion).
 * The stock matcher only allows a space before the trigger, so
 * `见[[笔记` and `中文#标签` never fired.
 */
export function completionMatcher(trigger: CompletionTrigger) {
  return ({
    $position,
  }: {
    $position: { pos: number; nodeBefore: { isText: boolean; text?: string } | null };
  }) => {
    const nodeBefore = $position.nodeBefore;
    if (!nodeBefore?.isText || !nodeBefore.text) return null;
    const match = matchCompletion(nodeBefore.text, trigger);
    if (!match) return null;
    return {
      range: { from: $position.pos - (nodeBefore.text.length - match.start), to: $position.pos },
      query: match.query,
      text: match.text,
    };
  };
}

type SuggestionListHandle = { onKeyDown: (event: KeyboardEvent) => boolean };

const SuggestionList = forwardRef<
  SuggestionListHandle,
  {
    items: CompletionItem[];
    command: (item: CompletionItem) => void;
    dismiss: () => void;
    lang: Lang;
  }
>(function SuggestionList({ items, command, dismiss, lang }, ref) {
  const [selected, setSelected] = useState(0);
  useEffect(() => setSelected(0), [items]);
  useImperativeHandle(ref, () => ({
    onKeyDown(event) {
      // An empty list must not swallow keys: Enter/Tab/arrows belong to
      // the document when there is nothing to pick.
      if (!items.length) return false;
      if (event.key === "ArrowDown") {
        setSelected((value) => (value + 1) % items.length);
        return true;
      }
      if (event.key === "ArrowUp") {
        setSelected((value) => (value - 1 + items.length) % items.length);
        return true;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        if (items[selected]) command(items[selected]);
        return true;
      }
      return false;
    },
  }));
  const { select, pointerHandlers } = usePointerSelect(command, (item) => item.id);
  return (
    <SuggestionShell
      label={tr(lang, "补全", "Completion")}
      onDismiss={dismiss}
      value={items[selected]?.id ?? ""}
      onValueChange={(value) => {
        const index = items.findIndex((item) => item.id === value);
        if (index >= 0) setSelected(index);
      }}
      className="mica-completion-popover"
    >
      <CommandList className="max-h-[300px]">
        <CommandEmpty>{tr(lang, "没有匹配项", "No matches")}</CommandEmpty>
        <CommandGroup>
          {items.map((item, index) => (
            <CommandItem
              key={item.id}
              value={item.id}
              onMouseEnter={() => setSelected(index)}
              onSelect={() => select(item)}
              {...pointerHandlers(item)}
              onPointerDown={(event) => {
                setSelected(index);
                pointerHandlers(item).onPointerDown(event);
              }}
              className="transition-colors"
            >
              <span className="min-w-0 truncate">{item.label}</span>
              {item.detail && <CommandShortcut className="max-w-40 truncate">{item.detail}</CommandShortcut>}
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </SuggestionShell>
  );
});

function suggestionRender(ctxRef: CtxRef, pluginKey: PluginKey) {
  let renderer: ReactRenderer<SuggestionListHandle> | null = null;
  let unmount: (() => void) | null = null;
  return {
    onStart(props: SuggestionProps<CompletionItem, CompletionItem>) {
      renderer = new ReactRenderer(SuggestionList, {
        props: {
          items: props.items,
          command: props.command,
          dismiss: () => exitSuggestion(props.editor.view, pluginKey),
          lang: ctxRef.current.lang,
        },
        editor: props.editor,
      });
      unmount = props.mount?.(renderer.element as HTMLElement) ?? null;
    },
    onUpdate(props: SuggestionProps<CompletionItem, CompletionItem>) {
      renderer?.updateProps({
        items: props.items,
        command: props.command,
        dismiss: () => exitSuggestion(props.editor.view, pluginKey),
        lang: ctxRef.current.lang,
      });
    },
    onKeyDown({ event }: { event: KeyboardEvent }) {
      if (event.key === "Escape") return true;
      return renderer?.ref?.onKeyDown(event) ?? false;
    },
    onExit() {
      unmount?.();
      renderer?.destroy();
      renderer = null;
      unmount = null;
    },
  };
}

function noteStem(path: string): string {
  return (path.split("/").pop() ?? path).replace(/\.md$/i, "");
}

function wikiItems(ctx: EditorCtx, query: string, embed: boolean): CompletionItem[] {
  const q = query.trim().toLowerCase();
  // Same-stem notes in different folders: the bare stem would resolve to
  // whichever note the resolver finds first, so insert the full path.
  const stemCounts = new Map<string, number>();
  for (const note of ctx.allNotes) {
    const stem = noteStem(note.path).toLowerCase();
    stemCounts.set(stem, (stemCounts.get(stem) ?? 0) + 1);
  }
  const notes = ctx.allNotes
    // Never suggest the note being edited (self-link / self-embed).
    .filter((note) => note.path !== ctx.notePath)
    .map((note) => ({ note, stem: noteStem(note.path) }))
    .filter(
      ({ note, stem }) =>
        !q ||
        stem.toLowerCase().includes(q) ||
        note.title.toLowerCase().includes(q) ||
        (note.aliases ?? []).some((alias) => alias.toLowerCase().includes(q)),
    )
    .slice(0, 8)
    .map(({ note, stem }) => {
      const ambiguous = (stemCounts.get(stem.toLowerCase()) ?? 0) > 1;
      return {
        id: `note:${note.path}`,
        label: stem,
        detail: ambiguous ? note.path : note.title !== stem ? note.title : note.path,
        target: ambiguous ? note.path.replace(/\.md$/i, "") : stem,
      };
    });
  if (!embed) return notes;
  const files = ctx.attachments
    .filter((file) => !q || file.path.toLowerCase().includes(q))
    .slice(0, 8)
    .map((file) => ({
      id: `file:${file.path}`,
      label: file.path.split("/").pop() ?? file.path,
      detail: file.path,
      target: file.path,
    }));
  return [...files, ...notes].slice(0, 10);
}

/** Trailing-space decision for a completion range (see ./completion). */
function trailingSpaceFor(
  editor: Editor,
  range: { from: number; to: number },
  kind: "wiki" | "embed" | "tag",
): boolean {
  const { doc } = editor.state;
  const $from = doc.resolve(range.from);
  const $to = doc.resolve(range.to);
  const beforeText = doc.textBetween($from.start(), range.from, "", "\uFFFC");
  const afterChar =
    range.to < $to.end()
      ? doc.textBetween(range.to, range.to + 1, "", "\uFFFC").charAt(0) || null
      : null;
  return completionTrailingSpace({ kind, beforeText, afterChar });
}

export function makeCompletion(ctxRef: CtxRef) {
  return Extension.create({
    name: "micaCompletion",
    addProseMirrorPlugins() {
      const editor = this.editor as Editor;
      const enabled = () => ctxRef.current.wikiComplete;
      const wikiKey = new PluginKey("micaWikiCompletion");
      const embedKey = new PluginKey("micaEmbedCompletion");
      const tagKey = new PluginKey("micaTagCompletion");
      return [
        Suggestion<CompletionItem, CompletionItem>({
          editor,
          char: "[[",
          pluginKey: wikiKey,
          // Portal menu: see SuggestionShell (outside tap = menu tap).
          dismissOnOutsideClick: false,
          allowSpaces: true,
          allowedPrefixes: null,
          findSuggestionMatch: completionMatcher("[["),
          shouldShow: ({ editor: ed, range }) => enabled() && completionAllowed(ed, range.from, "wiki"),
          items: ({ query }) => wikiItems(ctxRef.current, query, false),
          command: ({ editor: ed, range, props }) => {
            const target = props.target ?? props.label;
            const space = trailingSpaceFor(ed, range, "wiki");
            ed.chain()
              .focus()
              .deleteRange(range)
              .insertContent([
                { type: "wikiLink", attrs: { target, heading: null, alias: null } },
                ...(space ? [{ type: "text", text: " " }] : []),
              ])
              .run();
          },
          render: () => suggestionRender(ctxRef, wikiKey),
        }),
        Suggestion<CompletionItem, CompletionItem>({
          editor,
          char: "![[",
          pluginKey: embedKey,
          // Portal menu: see SuggestionShell (outside tap = menu tap).
          dismissOnOutsideClick: false,
          allowSpaces: true,
          allowedPrefixes: null,
          findSuggestionMatch: completionMatcher("![["),
          shouldShow: ({ editor: ed, range }) => enabled() && completionAllowed(ed, range.from, "wiki"),
          items: ({ query }) => wikiItems(ctxRef.current, query, true),
          command: ({ editor: ed, range, props }) => {
            const target = props.target ?? props.label;
            const space = trailingSpaceFor(ed, range, "embed");
            ed.chain()
              .focus()
              .deleteRange(range)
              .insertContent([
                {
                  type: "wikiEmbed",
                  attrs: { target, heading: null, alias: null, caption: "", width: null, height: null },
                },
                ...(space ? [{ type: "text", text: " " }] : []),
              ])
              .run();
          },
          render: () => suggestionRender(ctxRef, embedKey),
        }),
        Suggestion<CompletionItem, CompletionItem>({
          editor,
          char: "#",
          pluginKey: tagKey,
          // Portal menu: see SuggestionShell (outside tap = menu tap).
          dismissOnOutsideClick: false,
          allowSpaces: false,
          allowedPrefixes: null,
          findSuggestionMatch: completionMatcher("#"),
          shouldShow: ({ editor: ed, range }) => enabled() && completionAllowed(ed, range.from, "tag"),
          items: ({ query }) => {
            const q = query.trim().toLowerCase();
            const tags = new Set<string>();
            for (const note of ctxRef.current.allNotes) for (const tag of note.tags) tags.add(tag);
            return [...tags]
              .filter((tag) => !q || tag.toLowerCase().includes(q))
              .slice(0, 8)
              .map((tag) => ({ id: `tag:${tag}`, label: `#${tag}` }));
          },
          command: ({ editor: ed, range, props }) => {
            const space = trailingSpaceFor(ed, range, "tag");
            ed.chain()
              .focus()
              .deleteRange(range)
              .insertContent(space ? `${props.label} ` : props.label)
              .run();
          },
          render: () => suggestionRender(ctxRef, tagKey),
        }),
      ];
    },
  });
}

/**
 * Empty paragraphs render as nothing, never `&nbsp;`: the block
 * joiner already emits a separator per empty paragraph, so blank
 * lines round-trip as blank lines. The stock `&nbsp;` marker for
 * consecutive empty paragraphs leaked into the file as visible
 * junk (and the guard flags entities), while buying nothing here.
 */
export function makeParagraph() {
  return Paragraph.extend({
    renderMarkdown(node, helpers) {
      const content = Array.isArray(node.content) ? node.content : [];
      if (content.length === 0) return "";
      return helpers.renderChildren(content);
    },
  });
}
