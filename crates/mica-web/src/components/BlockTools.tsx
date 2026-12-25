// Block-specific tools (batch 3): code / image / callout / math /
// mermaid / link card. These extend the generic block template owned
// by batch 1 (handle, block menu, selection menu, source toggle,
// size-stable chrome) — nothing generic is reimplemented here. The
// template talks to a block tool only through BlockToolContext:
// read the Markdown source, write a replacement source, optionally
// replace a span (code caption lives in the following paragraph), and
// ask the template to open source editing.
//
// Size stability: every toolbar/popover/editor overlay below is
// absolutely positioned and never participates in layout, so entering
// or leaving a tool state does not move surrounding blocks. The one
// in-place editor (code) reuses the read-mode font metrics exactly.

import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  Captions,
  Check,
  Copy,
  Download,
  ExternalLink,
  Link2,
  Maximize2,
  Pencil,
  Replace,
  WrapText,
} from "lucide-react";
import { apiClient, encodePath } from "@/lib/api";
import { tr, type Lang } from "@/lib/i18n";
import { formatMath } from "@/lib/math";
import { cn } from "@/lib/utils";
import type { InlineHandlers } from "@/lib/markdown";
import {
  CODE_LANGUAGES,
  isMermaidBlock,
  isRemoteUrl,
  loadCodeWrap,
  parseFence,
  parseImageBlock,
  parseItalicCaption,
  parseLinkCard,
  parseMathBlock,
  replaceImageTarget,
  saveCodeWrap,
  serializeCaption,
  serializeMath,
  setCalloutType,
  setCodeContent,
  setCodeLanguage,
  setImageCaption,
  setImageWidth,
  type ImageInfo,
} from "@/lib/blockTools";
import { CalloutBlock, MathBlock, MermaidBlock } from "./ExtensionBlocks";
import { Segmented, Switch } from "./ui";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "./ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";

export type BlockToolContext = {
  lang: Lang;
  /** Replace this block's Markdown source. */
  onChangeBlock: (updated: string) => void;
  /** Replace this block plus the next `count - 1` blocks (code caption). */
  onReplaceSpan: (count: number, updated: string) => void;
  /** Ask the generic template to open source editing for this block. */
  onSourceEdit: () => void;
  onToast: (text: string, tone?: "info" | "error" | "success") => void;
};

export type BlockToolProps = {
  block: string;
  nextBlock?: string;
  ctx: BlockToolContext;
  handlers: InlineHandlers;
};

/** True when a block has specific tools and must not fall into source editing on click. */
export function hasBlockTools(block: string): boolean {
  const first = block.split("\n")[0] ?? "";
  if (parseFence(block)) return true;
  if (/^\s*>\s*\[![A-Za-z0-9_-]+\]/.test(first)) return true;
  if (parseMathBlock(block) !== null) return true;
  if (parseImageBlock(block)) return true;
  if (parseLinkCard(block)) return true;
  return false;
}

export function BlockToolContent(props: BlockToolProps) {
  const { block, ctx } = props;
  const first = block.split("\n")[0] ?? "";
  if (isMermaidBlock(block)) return <MermaidTool {...props} />;
  if (parseFence(block)) return <CodeTool {...props} />;
  if (/^\s*>\s*\[![A-Za-z0-9_-]+\]/.test(first)) {
    return (
      <CalloutBlock
        block={block}
        lang={ctx.lang}
        onDoubleClick={ctx.onSourceEdit}
        onWiki={(target, embed) => props.handlers.onWiki?.(target, embed)}
        onTag={(tag) => props.handlers.onTag?.(tag)}
        isWikiResolved={props.handlers.isWikiResolved}
        onChangeType={(type) => ctx.onChangeBlock(setCalloutType(block, type))}
      />
    );
  }
  if (parseMathBlock(block) !== null) return <MathTool {...props} />;
  const image = parseImageBlock(block);
  if (image) return <ImageTool {...props} image={image} />;
  const link = parseLinkCard(block);
  if (link) return <LinkCardTool {...props} title={link.title} url={link.url} domain={link.domain} />;
  return null;
}

function stop(event: { stopPropagation: () => void }) {
  event.stopPropagation();
}

async function copyText(ctx: BlockToolContext, text: string, done: string) {
  try {
    await navigator.clipboard.writeText(text);
    ctx.onToast(done, "success");
    return true;
  } catch {
    ctx.onToast(tr(ctx.lang, "无法访问剪贴板", "Clipboard unavailable"), "error");
    return false;
  }
}

/** Small overlay popover anchored inside a relative block; never affects layout. */
function ToolPopover({
  children,
  onClose,
  label,
}: {
  children: ReactNode;
  onClose: () => void;
  label: string;
}) {
  return (
    <div
      className="tool-popover"
      role="dialog"
      aria-label={label}
      onClick={stop}
      onDoubleClick={stop}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      {children}
    </div>
  );
}

// ------------------------------------------------------------------ code

const CODE_KEYWORDS = new Set([
  "abstract", "as", "async", "await", "break", "case", "catch", "class", "const", "continue",
  "crate", "def", "default", "defer", "delete", "do", "else", "enum", "export", "extends",
  "false", "finally", "fn", "for", "from", "func", "function", "go", "if", "impl", "import",
  "in", "instanceof", "interface", "internal", "is", "let", "loop", "match", "mod", "mut",
  "new", "nil", "none", "null", "of", "package", "pass", "private", "protected", "pub",
  "public", "raise", "return", "select", "self", "static", "struct", "super", "switch",
  "this", "throw", "trait", "true", "try", "type", "typeof", "unsafe", "use", "var",
  "virtual", "void", "where", "while", "with", "yield",
]);

const CODE_EXTENSIONS: Record<string, string> = {
  rust: "rs", python: "py", javascript: "js", typescript: "ts", tsx: "tsx", jsx: "jsx",
  json: "json", bash: "sh", sh: "sh", shell: "sh", sql: "sql", html: "html", css: "css",
  markdown: "md", md: "md", yaml: "yaml", yml: "yml", toml: "toml", go: "go", java: "java",
  c: "c", cpp: "cpp", text: "txt", "": "txt",
};

/** Minimal syntax highlighting: comments, strings, keywords, numbers, types, calls. */
function renderCodeTokens(code: string, langName: string): ReactNode[] {
  const langKey = langName.toLowerCase();
  const hashComment = ["python", "bash", "sh", "shell", "yaml", "yml", "toml", "ruby", "perl", "r"].includes(langKey);
  const commentPattern = hashComment
    ? "(#[^\\n]*)"
    : langKey === "sql" || langKey === "lua"
      ? "(--[^\\n]*)"
      : langKey === "html" || langKey === "xml"
        ? "(<!--[\\s\\S]*?-->)"
        : "(\\/\\*[\\s\\S]*?\\*\\/|\\/\\/[^\\n]*)";
  const pattern = new RegExp(
    `${commentPattern}|("(?:\\\\.|[^"\\\\\\n])*"|'(?:\\\\.|[^'\\\\\\n])*'|\`(?:\\\\.|[^\`\\\\])*\`)|(\\b\\d[\\d_]*(?:\\.\\d+)?\\b)|([A-Za-z_$][\\w$]*)`,
    "g",
  );
  const out: ReactNode[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  let index = 0;
  while ((match = pattern.exec(code)) !== null) {
    if (match.index > last) out.push(code.slice(last, match.index));
    const token = match[0];
    const key = `tok-${index++}`;
    if (match[1]) out.push(<span key={key} className="tok-c">{token}</span>);
    else if (match[2]) out.push(<span key={key} className="tok-s">{token}</span>);
    else if (match[3]) out.push(<span key={key} className="tok-n">{token}</span>);
    else if (CODE_KEYWORDS.has(token)) out.push(<span key={key} className="tok-k">{token}</span>);
    else if (/^[A-Z]/.test(token)) out.push(<span key={key} className="tok-t">{token}</span>);
    else if (/^\s*\(/.test(code.slice(match.index + token.length))) out.push(<span key={key} className="tok-f">{token}</span>);
    else out.push(token);
    last = match.index + token.length;
  }
  if (last < code.length) out.push(code.slice(last));
  return out;
}

function CodeTool({ block, nextBlock, ctx }: BlockToolProps) {
  const { lang } = ctx;
  const info = parseFence(block);
  const [wrap, setWrap] = useState<boolean>(() => loadCodeWrap());
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [captionOpen, setCaptionOpen] = useState(false);
  const [captionDraft, setCaptionDraft] = useState("");
  const [langQuery, setLangQuery] = useState("");
  const editRef = useRef<HTMLTextAreaElement | null>(null);
  if (!info) return null;
  const caption = parseItalicCaption(nextBlock);
  const languages = CODE_LANGUAGES.filter(
    (name) => !langQuery || name.includes(langQuery.toLowerCase()),
  );

  const commitEdit = () => {
    setEditing(false);
    if (draft !== info.code) ctx.onChangeBlock(setCodeContent(block, draft));
  };

  const saveCaption = () => {
    const text = captionDraft.trim();
    setCaptionOpen(false);
    if (text === (caption ?? "")) return;
    if (!text) {
      if (caption !== null) ctx.onReplaceSpan(2, block);
      return;
    }
    const combined = `${block}\n\n${serializeCaption(text)}`;
    ctx.onReplaceSpan(caption !== null ? 2 : 1, combined);
  };

  const onEditKey = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    const el = event.currentTarget;
    if (event.key === "Escape") {
      event.stopPropagation();
      setEditing(false);
      return;
    }
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      commitEdit();
      return;
    }
    if (event.key !== "Tab") return;
    event.preventDefault();
    const { selectionStart: start, selectionEnd: end, value } = el;
    if (event.shiftKey) {
      const lineStart = value.lastIndexOf("\n", start - 1) + 1;
      const indent = value.slice(lineStart).match(/^( {1,2}|\t)/)?.[0] ?? "";
      if (!indent) return;
      const next = value.slice(0, lineStart) + value.slice(lineStart + indent.length);
      setDraft(next);
      requestAnimationFrame(() => el.setSelectionRange(start - indent.length, end - indent.length));
    } else {
      const next = `${value.slice(0, start)}  ${value.slice(end)}`;
      setDraft(next);
      requestAnimationFrame(() => el.setSelectionRange(start + 2, start + 2));
    }
  };

  return (
    <div className="code-block tool-block" onDoubleClick={stop}>
      <div className="cb-head">
        <span className="cb-dots" aria-hidden="true">
          <i style={{ background: "#f87171" }} />
          <i style={{ background: "#fbbf24" }} />
          <i style={{ background: "#34d399" }} />
        </span>
        <span className="cb-fname">
          snippet.{CODE_EXTENSIONS[info.lang.toLowerCase()] ?? (info.lang.toLowerCase() || "txt")}
        </span>
        <DropdownMenu onOpenChange={(open) => { if (!open) setLangQuery(""); }}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="code-lang-btn badge violet"
              title={tr(lang, "代码语言", "Code language")}
              aria-label={tr(lang, "代码语言", "Code language")}
              onClick={stop}
            >
              {info.lang || tr(lang, "纯文本", "text")}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="code-lang-menu" onClick={stop}>
            <div className="code-lang-search">
              <Input
                value={langQuery}
                onChange={(event) => setLangQuery(event.target.value)}
                onKeyDown={stop}
                placeholder={tr(lang, "搜索语言", "Search language")}
                aria-label={tr(lang, "搜索语言", "Search language")}
              />
            </div>
            {languages.map((name) => (
              <DropdownMenuItem
                key={name}
                disabled={name === (info.lang || "text")}
                onSelect={() => ctx.onChangeBlock(setCodeLanguage(block, name))}
              >
                {name === "text" ? tr(lang, "纯文本", "text") : name}
              </DropdownMenuItem>
            ))}
            {languages.length === 0 && (
              <div className="tool-empty">{tr(lang, "无匹配语言", "No matching language")}</div>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        <span className="cb-sp" />
        <span className="cb-tool" title={tr(lang, "自动换行（本地偏好）", "Wrap code (local preference)")}>
          <WrapText className="size-3.5" aria-hidden="true" />
          <Switch
            checked={wrap}
            label={tr(lang, "自动换行", "Wrap code")}
            onChange={(next) => {
              setWrap(next);
              saveCodeWrap(next);
            }}
          />
        </span>
        <button
          type="button"
          className={cn("code-copy-btn", caption !== null && "has-caption")}
          title={tr(lang, "说明文字（块下斜体行）", "Caption (italic line below)")}
          aria-label={tr(lang, "说明文字", "Caption")}
          onClick={(event) => {
            stop(event);
            setCaptionDraft(caption ?? "");
            setCaptionOpen((open) => !open);
          }}
        >
          <Captions className="size-3.5" />
        </button>
        <button
          type="button"
          className="code-copy-btn"
          title={tr(lang, "复制代码", "Copy code")}
          aria-label={tr(lang, "复制代码", "Copy code")}
          onClick={async (event) => {
            stop(event);
            if (await copyText(ctx, info.code, tr(lang, "代码已复制", "Code copied"))) {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1400);
            }
          }}
        >
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
        </button>
      </div>
      {captionOpen && (
        <ToolPopover label={tr(lang, "说明文字", "Caption")} onClose={() => setCaptionOpen(false)}>
          <Input
            autoFocus
            value={captionDraft}
            onChange={(event) => setCaptionDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") saveCaption();
            }}
            placeholder={tr(lang, "说明文字，留空删除", "Caption; empty removes it")}
            aria-label={tr(lang, "说明文字", "Caption")}
          />
          <div className="tool-popover-actions">
            <Button type="button" size="sm" variant="ghost" onClick={() => setCaptionOpen(false)}>
              {tr(lang, "取消", "Cancel")}
            </Button>
            <Button type="button" size="sm" onClick={saveCaption}>
              {tr(lang, "保存", "Save")}
            </Button>
          </div>
        </ToolPopover>
      )}
      {editing ? (
        <textarea
          ref={editRef}
          className={cn("code-edit", wrap && "wrap")}
          value={draft}
          rows={Math.max(1, draft.split("\n").length)}
          spellCheck={false}
          aria-label={tr(lang, "编辑代码", "Edit code")}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onEditKey}
          onBlur={commitEdit}
          onClick={stop}
        />
      ) : (
        <pre
          className={cn(wrap && "wrap")}
          title={tr(lang, "点击编辑代码", "Click to edit code")}
          onClick={(event) => {
            stop(event);
            setDraft(info.code);
            setEditing(true);
            requestAnimationFrame(() => editRef.current?.focus());
          }}
        >
          <code>{renderCodeTokens(info.code, info.lang)}</code>
        </pre>
      )}
    </div>
  );
}

// --------------------------------------------------------------- mermaid

type MermaidMode = "preview" | "source" | "split";

function MermaidTool({ block, ctx }: BlockToolProps) {
  const { lang } = ctx;
  const info = parseFence(block);
  const [mode, setMode] = useState<MermaidMode>("preview");
  const [draft, setDraft] = useState("");
  if (!info) return null;

  const openMode = (next: MermaidMode) => {
    if (next !== "preview" && mode === "preview") setDraft(info.code);
    if (next === "preview") commit();
    setMode(next);
  };
  const commit = () => {
    if (mode !== "preview" && draft !== info.code) {
      ctx.onChangeBlock(setCodeContent(block, draft));
    }
  };

  const editor = (
    <textarea
      className="mermaid-edit"
      value={draft}
      spellCheck={false}
      aria-label={tr(lang, "编辑 Mermaid 源码", "Edit Mermaid source")}
      onChange={(event) => setDraft(event.target.value)}
      onClick={stop}
      onDoubleClick={stop}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          setDraft(info.code);
          setMode("preview");
        }
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          commit();
          setMode("preview");
        }
      }}
    />
  );

  return (
    <div className="tool-block mermaid-tool" onDoubleClick={stop}>
      <MermaidBlock
        block={block}
        code={info.code}
        lang={lang}
        onDoubleClick={() => undefined}
      />
      {mode === "source" && <div className="tool-overlay-fill">{editor}</div>}
      {mode === "split" && (
        <div className="tool-overlay-fill mermaid-split">
          {editor}
          <div className="mermaid-split-preview">
            <MermaidBlock block={block} code={draft} lang={lang} onDoubleClick={() => undefined} />
          </div>
        </div>
      )}
      <div className="tool-toolbar" onClick={stop} onDoubleClick={stop}>
        <Segmented
          value={mode}
          label={tr(lang, "Mermaid 显示方式", "Mermaid view")}
          onChange={openMode}
          options={[
            { value: "preview", label: tr(lang, "预览", "Preview") },
            { value: "source", label: tr(lang, "源码", "Source") },
            { value: "split", label: tr(lang, "分屏", "Split") },
          ]}
        />
        <button
          type="button"
          className="tool-btn"
          title={tr(lang, "复制 Mermaid 源码", "Copy Mermaid source")}
          aria-label={tr(lang, "复制 Mermaid 源码", "Copy Mermaid source")}
          onClick={() => void copyText(ctx, info.code, tr(lang, "源码已复制", "Source copied"))}
        >
          <Copy className="size-3.5" />
        </button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ math

function MathTool({ block, ctx }: BlockToolProps) {
  const { lang } = ctx;
  const tex = parseMathBlock(block) ?? "";
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(tex);
  const preview = draft.trim() ? formatMath(draft) : "";

  const save = () => {
    setOpen(false);
    if (draft.trim() !== tex) ctx.onChangeBlock(serializeMath(draft));
  };

  return (
    <div className="tool-block math-tool" onDoubleClick={stop}>
      <div
        role="button"
        tabIndex={0}
        title={tr(lang, "点击编辑公式", "Click to edit formula")}
        aria-label={tr(lang, "编辑公式", "Edit formula")}
        onClick={(event) => {
          stop(event);
          setDraft(tex);
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            setDraft(tex);
            setOpen(true);
          }
        }}
      >
        <MathBlock block={block} lang={lang} />
      </div>
      <div className="tool-toolbar" onClick={stop} onDoubleClick={stop}>
        <button
          type="button"
          className="tool-btn"
          title={tr(lang, "编辑公式", "Edit formula")}
          aria-label={tr(lang, "编辑公式", "Edit formula")}
          onClick={() => {
            setDraft(tex);
            setOpen(true);
          }}
        >
          <Pencil className="size-3.5" />
        </button>
        <button
          type="button"
          className="tool-btn"
          title={tr(lang, "复制 TeX", "Copy TeX")}
          aria-label={tr(lang, "复制 TeX", "Copy TeX")}
          onClick={() => void copyText(ctx, tex, tr(lang, "TeX 已复制", "TeX copied"))}
        >
          <Copy className="size-3.5" />
        </button>
      </div>
      {open && (
        <div
          className="tool-overlay-panel math-editor"
          role="dialog"
          aria-label={tr(lang, "编辑公式", "Edit formula")}
          onClick={stop}
          onDoubleClick={stop}
        >
          <Textarea
            autoFocus
            value={draft}
            rows={Math.min(6, Math.max(2, draft.split("\n").length))}
            spellCheck={false}
            aria-label="TeX"
            placeholder="E = mc^2"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                setOpen(false);
              }
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                save();
              }
            }}
          />
          <div className="math-preview" role="math" aria-label={draft}>
            {preview || tr(lang, "预览", "Preview")}
          </div>
          <div className="tool-popover-actions">
            <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
              {tr(lang, "取消", "Cancel")}
            </Button>
            <Button type="button" size="sm" onClick={save}>
              {tr(lang, "保存", "Save")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

// ----------------------------------------------------------------- image

function imageSrc(target: string): string {
  return isRemoteUrl(target) ? target : `/api/asset/${encodePath(target)}`;
}

function ImageTool({ block, ctx, image }: BlockToolProps & { image: ImageInfo }) {
  const { lang } = ctx;
  const src = imageSrc(image.target);
  const canResize = !isRemoteUrl(image.target);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const [captionOpen, setCaptionOpen] = useState(false);
  const [captionDraft, setCaptionDraft] = useState("");
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [replaceUrl, setReplaceUrl] = useState("");
  const [fullscreen, setFullscreen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const figureRef = useRef<HTMLElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const width = dragWidth ?? image.width;

  useEffect(() => setDragWidth(null), [image.width, image.target]);

  const startDrag = (side: 1 | -1) => (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!canResize) return;
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startWidth = figureRef.current?.getBoundingClientRect().width ?? image.width ?? 400;
    const move = (ev: PointerEvent) => {
      const next = Math.min(2000, Math.max(48, Math.round(startWidth + side * (ev.clientX - startX))));
      setDragWidth(next);
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      const next = Math.min(2000, Math.max(48, Math.round(startWidth + side * (ev.clientX - startX))));
      setDragWidth(next);
      if (next !== image.width) ctx.onChangeBlock(setImageWidth(block, next));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const nudgeWidth = (delta: number) => {
    const current = width ?? figureRef.current?.getBoundingClientRect().width ?? 400;
    const next = Math.min(2000, Math.max(48, Math.round(current + delta)));
    setDragWidth(next);
    ctx.onChangeBlock(setImageWidth(block, next));
  };

  const saveCaption = () => {
    setCaptionOpen(false);
    if (captionDraft.trim() !== image.caption) {
      ctx.onChangeBlock(setImageCaption(block, captionDraft));
    }
  };

  const applyReplace = (target: string) => {
    const trimmed = target.trim();
    if (!trimmed) return;
    setReplaceOpen(false);
    setReplaceUrl("");
    ctx.onChangeBlock(replaceImageTarget(block, trimmed));
  };

  const uploadReplace = async (file: File) => {
    setUploading(true);
    try {
      const result = await apiClient.uploadAttachments([file]);
      const path = result.files?.[0]?.path ?? result.path;
      if (!path) throw new Error("empty upload result");
      applyReplace(path);
      ctx.onToast(tr(lang, "图片已替换", "Image replaced"), "success");
    } catch {
      ctx.onToast(tr(lang, "上传失败，图片未替换", "Upload failed; image unchanged"), "error");
    } finally {
      setUploading(false);
    }
  };

  const downloadName = image.target.split("/").pop() || "image";

  return (
    <figure
      ref={figureRef}
      className="tool-block image-tool"
      style={width ? { width: `${width}px` } : undefined}
      onDoubleClick={stop}
    >
      <img src={src} alt={image.caption || image.target} loading="lazy" draggable={false} />
      {image.caption && <figcaption className="image-caption">{image.caption}</figcaption>}
      {canResize && (
        <>
          <button
            type="button"
            className="image-handle left"
            aria-label={tr(lang, "拖拽调整图片宽度", "Drag to resize image")}
            title={tr(lang, "拖拽调整宽度（方向键微调）", "Drag to resize (arrow keys nudge)")}
            onPointerDown={startDrag(-1)}
            onClick={stop}
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft") { event.preventDefault(); nudgeWidth(-10); }
              if (event.key === "ArrowRight") { event.preventDefault(); nudgeWidth(10); }
            }}
          />
          <button
            type="button"
            className="image-handle right"
            aria-label={tr(lang, "拖拽调整图片宽度", "Drag to resize image")}
            title={tr(lang, "拖拽调整宽度（方向键微调）", "Drag to resize (arrow keys nudge)")}
            onPointerDown={startDrag(1)}
            onClick={stop}
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft") { event.preventDefault(); nudgeWidth(-10); }
              if (event.key === "ArrowRight") { event.preventDefault(); nudgeWidth(10); }
            }}
          />
          {dragWidth !== null && <span className="image-width-badge">{dragWidth}px</span>}
        </>
      )}
      <div className="tool-toolbar" onClick={stop}>
        <button
          type="button"
          className="tool-btn"
          title={tr(lang, "图注（借 alt 文本）", "Caption (stored as alt text)")}
          aria-label={tr(lang, "图注", "Caption")}
          onClick={() => {
            setCaptionDraft(image.caption);
            setReplaceOpen(false);
            setCaptionOpen((open) => !open);
          }}
        >
          <Captions className="size-3.5" />
        </button>
        <button
          type="button"
          className="tool-btn"
          title={tr(lang, "替换图片", "Replace image")}
          aria-label={tr(lang, "替换图片", "Replace image")}
          onClick={() => {
            setCaptionOpen(false);
            setReplaceOpen((open) => !open);
          }}
        >
          <Replace className="size-3.5" />
        </button>
        <a
          className="tool-btn"
          href={src}
          download={downloadName}
          target={isRemoteUrl(image.target) ? "_blank" : undefined}
          rel={isRemoteUrl(image.target) ? "noopener noreferrer" : undefined}
          title={tr(lang, "下载图片", "Download image")}
          aria-label={tr(lang, "下载图片", "Download image")}
          onClick={stop}
        >
          <Download className="size-3.5" />
        </a>
        <button
          type="button"
          className="tool-btn"
          title={tr(lang, "全屏预览", "Fullscreen preview")}
          aria-label={tr(lang, "全屏预览", "Fullscreen preview")}
          onClick={() => setFullscreen(true)}
        >
          <Maximize2 className="size-3.5" />
        </button>
      </div>
      {captionOpen && (
        <ToolPopover label={tr(lang, "图注", "Caption")} onClose={() => setCaptionOpen(false)}>
          <Input
            autoFocus
            value={captionDraft}
            onChange={(event) => setCaptionDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") saveCaption();
            }}
            placeholder={tr(lang, "图注，留空删除", "Caption; empty removes it")}
            aria-label={tr(lang, "图注", "Caption")}
          />
          <div className="tool-popover-actions">
            <Button type="button" size="sm" variant="ghost" onClick={() => setCaptionOpen(false)}>
              {tr(lang, "取消", "Cancel")}
            </Button>
            <Button type="button" size="sm" onClick={saveCaption}>
              {tr(lang, "保存", "Save")}
            </Button>
          </div>
        </ToolPopover>
      )}
      {replaceOpen && (
        <ToolPopover label={tr(lang, "替换图片", "Replace image")} onClose={() => setReplaceOpen(false)}>
          <Input
            autoFocus
            value={replaceUrl}
            onChange={(event) => setReplaceUrl(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") applyReplace(replaceUrl);
            }}
            placeholder={tr(lang, "附件路径或图片链接", "Attachment path or image URL")}
            aria-label={tr(lang, "附件路径或图片链接", "Attachment path or image URL")}
          />
          <div className="tool-popover-actions">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={uploading}
              onClick={() => fileRef.current?.click()}
            >
              {uploading ? tr(lang, "上传中…", "Uploading…") : tr(lang, "上传文件", "Upload file")}
            </Button>
            <Button type="button" size="sm" onClick={() => applyReplace(replaceUrl)}>
              {tr(lang, "替换", "Replace")}
            </Button>
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            hidden
            aria-label={tr(lang, "上传图片文件", "Upload image file")}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void uploadReplace(file);
            }}
          />
        </ToolPopover>
      )}
      <Dialog open={fullscreen} onOpenChange={setFullscreen}>
        <DialogContent className="image-fullscreen" onClick={stop}>
          <DialogTitle className="sr-only">{image.caption || image.target}</DialogTitle>
          <DialogDescription className="sr-only">
            {tr(lang, "图片全屏预览", "Fullscreen image preview")}
          </DialogDescription>
          <img src={src} alt={image.caption || image.target} />
          {image.caption && <p className="image-caption">{image.caption}</p>}
        </DialogContent>
      </Dialog>
    </figure>
  );
}

// ------------------------------------------------------------- link card

function LinkCardTool({
  ctx,
  title,
  url,
  domain,
}: BlockToolProps & { title: string; url: string; domain: string }) {
  const { lang } = ctx;
  return (
    <div className="tool-block link-card-tool">
      <a
        className="link-card"
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        onClick={stop}
        onDoubleClick={(event) => {
          event.preventDefault();
          stop(event);
          ctx.onSourceEdit();
        }}
      >
        <span className="link-card-avatar" aria-hidden="true">
          {domain.slice(0, 1).toUpperCase()}
        </span>
        <span className="link-card-body">
          <span className="link-card-title">{title}</span>
          <span className="link-card-domain">
            <Link2 className="size-3" aria-hidden="true" /> {domain}
          </span>
        </span>
        <ExternalLink className="size-4 link-card-open" aria-hidden="true" />
      </a>
      <div className="tool-toolbar" onClick={stop}>
        <button
          type="button"
          className="tool-btn"
          title={tr(lang, "复制链接", "Copy link")}
          aria-label={tr(lang, "复制链接", "Copy link")}
          onClick={() => void copyText(ctx, url, tr(lang, "链接已复制", "Link copied"))}
        >
          <Copy className="size-3.5" />
        </button>
        <button
          type="button"
          className="tool-btn"
          title={tr(lang, "编辑链接原文", "Edit link source")}
          aria-label={tr(lang, "编辑链接原文", "Edit link source")}
          onClick={ctx.onSourceEdit}
        >
          <Pencil className="size-3.5" />
        </button>
      </div>
    </div>
  );
}
