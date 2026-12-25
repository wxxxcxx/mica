// Tiptap (ProseMirror) block editor — ADR 0019.
//
// Contract with EditorView: `value` is the note body Markdown (frontmatter
// already split off outside the editor). The editor only calls onChange
// after an actual document edit, so opening a note never rewrites it;
// saving stays on EditorView's existing PATCH + expected_hash CAS path.
// Whole-document canonicalisation on save is the accepted ADR 0019 trade-off.
//
// UI (batch 3): drag handle + block menu, right-click / long-press menu
// (same definition), selection bubble menu (§5.1 scope), slash menu, table
// handles, code/image/Mermaid/math NodeViews, mobile keyboard toolbar.
// Every tool is an overlay; block layout never changes on hover/selection.
import { useEffect, useRef, useState } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { BubbleMenu, FloatingMenu } from "@tiptap/react/menus";
import { DragHandle } from "@tiptap/extension-drag-handle-react";
import StarterKit from "@tiptap/starter-kit";
import { Markdown } from "@tiptap/markdown";
import { TableKit } from "@tiptap/extension-table";
import { TaskList } from "@tiptap/extension-task-list";
import { Highlight } from "@tiptap/extension-highlight";
import { Placeholder } from "@tiptap/extension-placeholder";
import { FileHandler } from "@tiptap/extension-file-handler";
import { Extension, type Node as _Node } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { createLowlight } from "lowlight";
// Curated grammar set matching CODE_LANGUAGES; `common` would ship ~40
// extra grammars into the single binary (migration doc §5.8 volume gate).
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import csharp from "highlight.js/lib/languages/csharp";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import go from "highlight.js/lib/languages/go";
import graphql from "highlight.js/lib/languages/graphql";
import xml from "highlight.js/lib/languages/xml";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import kotlin from "highlight.js/lib/languages/kotlin";
import lua from "highlight.js/lib/languages/lua";
import markdown from "highlight.js/lib/languages/markdown";
import perl from "highlight.js/lib/languages/perl";
import php from "highlight.js/lib/languages/php";
import powershell from "highlight.js/lib/languages/powershell";
import python from "highlight.js/lib/languages/python";
import r from "highlight.js/lib/languages/r";
import ruby from "highlight.js/lib/languages/ruby";
import rust from "highlight.js/lib/languages/rust";
import scala from "highlight.js/lib/languages/scala";
import shell from "highlight.js/lib/languages/shell";
import sql from "highlight.js/lib/languages/sql";
import swift from "highlight.js/lib/languages/swift";
import typescript from "highlight.js/lib/languages/typescript";
import yaml from "highlight.js/lib/languages/yaml";
import ini from "highlight.js/lib/languages/ini";
import { GripVertical, Plus } from "lucide-react";
import "katex/dist/katex.min.css";
import "./tiptap.css";
import { tr, type Lang } from "@/lib/i18n";
import type { Prefs } from "@/lib/prefs";
import type { AttachmentInfo, NoteSummary } from "@/lib/types";
import { apiClient } from "@/lib/api";
import { stripFrontmatter } from "@/lib/markdown";
import {
  MicaHardBreak,
  MicaLink,
  makeBlockMath,
  makeCallout,
  makeCompletion,
  makeInlineMath,
  makeMicaImage,
  makeTaskItem,
  makeTagDecoration,
  makeWikiEmbed,
  makeWikiLink,
  type CtxRef,
  type EditorCtx,
} from "./extensions";
import { makeCodeBlock } from "./codeview";
import {
  BlockMenuItems,
  MobileToolbar,
  SelectionToolbar,
  makeSlash,
  selectionMenuShouldShow,
  type BlockMenuActions,
} from "./menus";
import { TableOverlay } from "./tableui";
import {
  blockAt,
  blockMarkdown,
  currentBlock,
  deleteBlock,
  duplicateBlock,
  insertParagraphAfter,
  moveBlock,
  replaceBlockWithMarkdown,
  selectBlock,
  type BlockRef,
} from "./blockops";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "../ui/context-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";

export type TiptapEditorProps = {
  lang: Lang;
  prefs: Prefs;
  /** Note path; changing it remounts the editor with the new body. */
  notePath: string;
  value: string;
  allNotes: NoteSummary[];
  attachments: AttachmentInfo[];
  onChange: (markdown: string) => void;
  onWiki: (target: string, embed: boolean) => void;
  onOpenTag: (tag: string) => void;
  isWikiResolved: (target: string) => boolean;
  uploadFiles: (files: File[]) => Promise<string[]>;
  onToast: (text: string, tone?: "info" | "error" | "success") => void;
};

const lowlight = createLowlight({
  bash, c, cpp, csharp, css, diff, dockerfile, go, graphql, xml, html: xml,
  java, javascript, js: javascript, json, jsx: javascript, kotlin, lua,
  markdown, md: markdown, perl, php, powershell, python, py: python, r,
  ruby, rust, scala, shell, sql, swift, toml: ini, tsx: typescript,
  typescript, ts: typescript, vue: xml, yaml, yml: yaml,
});

/** Block-selection keyboard layer (replication doc §3). */
const BlockKeys = Extension.create({
  name: "micaBlockKeys",
  addKeyboardShortcuts() {
    const editor = this.editor as Editor;
    return {
      Escape: () => {
        const block = currentBlock(editor);
        if (!block) return false;
        return selectBlock(editor, block.pos);
      },
      ArrowDown: () => {
        const { selection } = editor.state;
        if (!(selection instanceof NodeSelection)) return false;
        const next = blockAt(editor, selection.to + 1);
        return next ? selectBlock(editor, next.pos) : false;
      },
      ArrowUp: () => {
        const { selection } = editor.state;
        if (!(selection instanceof NodeSelection)) return false;
        const prev = blockAt(editor, Math.max(0, selection.from - 1));
        return prev && prev.pos !== selection.from ? selectBlock(editor, prev.pos) : false;
      },
      Enter: () => {
        const { selection } = editor.state;
        if (!(selection instanceof NodeSelection)) return false;
        const inside = Math.min(selection.from + 1, selection.to - 1);
        editor.view.dispatch(
          editor.state.tr.setSelection(TextSelection.create(editor.state.doc, inside)),
        );
        return true;
      },
      "Mod-d": () => {
        const block = currentBlock(editor);
        if (!block) return false;
        duplicateBlock(editor, block);
        return true;
      },
      "Mod-Shift-ArrowUp": () => {
        const block = currentBlock(editor);
        return block ? moveBlock(editor, block, -1) : false;
      },
      "Mod-Shift-ArrowDown": () => {
        const block = currentBlock(editor);
        return block ? moveBlock(editor, block, 1) : false;
      },
      "Mod-Enter": () => {
        if (editor.isActive("taskItem")) {
          const checked = Boolean(editor.getAttributes("taskItem").checked);
          return editor.chain().focus().updateAttributes("taskItem", { checked: !checked }).run();
        }
        return false;
      },
      "Mod-a": () => {
        const { selection, doc } = editor.state;
        if (selection instanceof NodeSelection) {
          return editor.commands.selectAll();
        }
        const block = currentBlock(editor);
        if (!block) return false;
        const $from = doc.resolve(selection.from);
        const parent = $from.parent;
        const textSelected =
          selection.from === $from.start() && selection.to === $from.end();
        if (!textSelected && parent.isTextblock && parent.textContent.length > 0) {
          editor.view.dispatch(
            editor.state.tr.setSelection(
              TextSelection.create(doc, $from.start(), $from.end()),
            ),
          );
          return true;
        }
        return selectBlock(editor, block.pos);
      },
      Delete: () => {
        const { selection } = editor.state;
        if (!(selection instanceof NodeSelection)) return false;
        deleteBlock(editor, { pos: selection.from, node: selection.node });
        return true;
      },
      Backspace: () => {
        const { selection } = editor.state;
        if (!(selection instanceof NodeSelection)) return false;
        deleteBlock(editor, { pos: selection.from, node: selection.node });
        return true;
      },
    };
  },
});


/**
 * Vertical offset that puts the drag handle's centre on the first line's
 * text baseline (not the block's top edge): first textblock top +
 * padding + half line-height + ~0.35em (baseline below the line centre),
 * minus half the 24px handle. Measured from the live DOM so headings,
 * list items and quotes all line up; overlay-only, layout untouched.
 */
function firstLineBaselineOffset(editor: Editor, pos: number): number {
  const dom = editor.view.nodeDOM(pos);
  if (!(dom instanceof HTMLElement)) return 0;
  const title = dom.querySelector<HTMLElement>(".mica-callout-title");
  let el: HTMLElement | null = title;
  if (!el) {
    const walker = document.createTreeWalker(dom, NodeFilter.SHOW_TEXT);
    let textNode = walker.nextNode();
    while (textNode && !textNode.textContent?.trim()) textNode = walker.nextNode();
    const parent = textNode?.parentElement ?? null;
    el = parent?.closest<HTMLElement>("p, h1, h2, h3, h4, h5, h6, pre, li, td, th") ?? parent;
  }
  if (!el && dom.matches("p, h1, h2, h3, h4, h5, h6, li, blockquote")) el = dom;
  if (!el) return 0;
  const style = getComputedStyle(el);
  const fontSize = parseFloat(style.fontSize) || 16;
  const lineHeight = parseFloat(style.lineHeight) || fontSize * 1.72;
  const paddingTop = parseFloat(style.paddingTop) || 0;
  const baseline =
    el.getBoundingClientRect().top - dom.getBoundingClientRect().top +
    paddingTop + lineHeight / 2 + fontSize * 0.35;
  return Math.max(0, Math.min(56, Math.round(baseline - 12)));
}

export function buildExtensions(props: TiptapEditorProps, ctxRef: CtxRef) {
  return [
    StarterKit.configure({
      underline: false,
      link: false,
      codeBlock: false,
      hardBreak: false,
    }),
    Markdown.configure({ indentation: { style: "space", size: 2 } }),
    MicaHardBreak,
    MicaLink.configure({ openOnClick: false, autolink: true }),
    TableKit.configure({ table: { resizable: false } }),
    TaskList,
    makeTaskItem(ctxRef).configure({ nested: true }),
    Highlight,
    makeMicaImage(ctxRef),
    Placeholder.configure({
      placeholder: tr(props.lang, "输入 / 插入块，或直接开始写…", "Type / for blocks, or just start writing…"),
    }),
    makeInlineMath(ctxRef),
    makeBlockMath(ctxRef),
    makeWikiEmbed(ctxRef),
    makeWikiLink(ctxRef),
    makeCallout(ctxRef),
    makeTagDecoration(ctxRef),
    makeCompletion(ctxRef),
    makeSlash(ctxRef),
    makeCodeBlock(ctxRef, lowlight),
    BlockKeys,
    FileHandler.configure({
      allowedMimeTypes: ["image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml"],
      onPaste: (editor, files) => void insertUploaded(editor, props, files),
      onDrop: (editor, files, pos) => void insertUploaded(editor, props, files, pos),
    }),
  ];
}

async function insertUploaded(
  editor: Editor,
  props: TiptapEditorProps,
  files: File[],
  pos?: number,
) {
  try {
    const paths = await props.uploadFiles(files);
    const content = paths.map((path) => `![[${path}]]`).join("\n\n");
    if (!content) return;
    if (pos !== undefined) {
      editor.chain().focus().insertContentAt(pos, content, { contentType: "markdown" }).run();
    } else {
      editor.chain().focus().insertContent(content, { contentType: "markdown" }).run();
    }
  } catch (err) {
    props.onToast(err instanceof Error ? err.message : "Upload failed", "error");
  }
}

export function TiptapEditor(props: TiptapEditorProps) {
  const propsRef = useRef(props);
  propsRef.current = props;
  const wrapRef = useRef<HTMLDivElement>(null);
  const [hoverBlock, setHoverBlock] = useState<BlockRef | null>(null);
  const [handleMenuOpen, setHandleMenuOpen] = useState(false);
  const [handleOffset, setHandleOffset] = useState(0);
  const [contextBlock, setContextBlock] = useState<BlockRef | null>(null);
  const [sourceEdit, setSourceEdit] = useState<{ block: BlockRef; draft: string } | null>(null);
  const [moveTo, setMoveTo] = useState<BlockRef | null>(null);
  const [moveQuery, setMoveQuery] = useState("");
  const longPressRef = useRef<{ timer: number; x: number; y: number } | null>(null);

  const ctxRef = useRef<EditorCtx>(null as unknown as EditorCtx);
  ctxRef.current = {
    lang: props.lang,
    allNotes: props.allNotes,
    attachments: props.attachments,
    onWiki: props.onWiki,
    onOpenTag: props.onOpenTag,
    isWikiResolved: props.isWikiResolved,
    wikiComplete: props.prefs.wikiComplete,
    uploadFiles: props.uploadFiles,
    onToast: props.onToast,
    loadNotePreview: async (target) => {
      const wanted = target.trim().toLowerCase();
      const note = propsRef.current.allNotes.find((entry) => {
        const stem = (entry.path.split("/").pop() ?? "").replace(/\.md$/i, "");
        return (
          stem.toLowerCase() === wanted ||
          entry.title.toLowerCase() === wanted ||
          (entry.aliases ?? []).some((alias) => alias.toLowerCase() === wanted)
        );
      });
      if (!note || note.path === propsRef.current.notePath) return null;
      try {
        const detail = await apiClient.note(note.path);
        const body = stripFrontmatter(detail.content).trim();
        return body.length > 600 ? `${body.slice(0, 600)}…` : body;
      } catch {
        return null;
      }
    },
  };
  const ctx = ctxRef.current;
  const emittedRef = useRef<string | null>(null);

  const editor = useEditor(
    {
      extensions: buildExtensions(props, ctxRef),
      content: props.value,
      contentType: "markdown",
      enableInputRules: props.prefs.mdShortcuts,
      editorProps: {
        attributes: {
          class: "tiptap-doc",
          spellcheck: String(props.prefs.spellcheck),
        },
        handlePaste: (_view, event) => {
          const text = event.clipboardData?.getData("text/plain") ?? "";
          if (!text || !editor) return false;
          if (text.includes("\t") && text.trim().includes("\n")) {
            const rows = text.trim().split(/\r?\n/).map((line) => line.split("\t"));
            const width = Math.max(...rows.map((row) => row.length));
            const cell = (value: string) => value.replace(/\|/g, "\\|").trim() || " ";
            const head = `| ${Array.from({ length: width }, (_, i) => cell(rows[0][i] ?? "")).join(" | ")} |`;
            const sep = `| ${Array.from({ length: width }, () => "---").join(" | ")} |`;
            const rest = rows
              .slice(1)
              .map((row) => `| ${Array.from({ length: width }, (_, i) => cell(row[i] ?? "")).join(" | ")} |`);
            editor
              .chain()
              .focus()
              .insertContent([head, sep, ...rest].join("\n"), { contentType: "markdown" })
              .run();
            return true;
          }
          const hasHtml = Boolean(event.clipboardData?.getData("text/html"));
          const looksMarkdown =
            /(^|\n)(#{1,6} |[-*+] |\d+\. |> |```|\|.*\|)/.test(text) ||
            text.includes("[[") ||
            (text.includes("\n\n") && /[*_`~\[]/.test(text));
          if (!hasHtml && looksMarkdown) {
            editor.chain().focus().insertContent(text, { contentType: "markdown" }).run();
            return true;
          }
          return false;
        },
      },
      onUpdate: ({ editor: ed, transaction }) => {
        if (!transaction.docChanged) return;
        const markdown = ed.getMarkdown();
        const normalized = markdown.endsWith("\n") || markdown === "" ? markdown : `${markdown}\n`;
        emittedRef.current = normalized;
        propsRef.current.onChange(normalized);
      },
    },
    [props.notePath],
  );

  useEffect(() => {
    if (!editor) return;
    if (emittedRef.current === props.value) return;
    if (editor.getMarkdown() === props.value.replace(/\n$/, "")) return;
    emittedRef.current = props.value;
    editor.commands.setContent(props.value, { contentType: "markdown", emitUpdate: false });
  }, [editor, props.value]);

  if (!editor) return <div className="tiptap-wrap" style={{ minHeight: 240 }} />;

  const actions: BlockMenuActions = {
    onSourceEdit: (block) =>
      setSourceEdit({ block, draft: blockMarkdown(editor, block) }),
    onConvertToPage: (block) => {
      void (async () => {
        try {
          const markdown = blockMarkdown(editor, block);
          const firstLine = markdown.split("\n")[0].replace(/^#+\s*/, "").trim();
          const created = await apiClient.createNote({
            title: firstLine.slice(0, 60) || tr(props.lang, "未命名", "Untitled"),
            body: `${markdown}\n`,
          });
          const stem = (created.path.split("/").pop() ?? created.path).replace(/\.md$/i, "");
          editor.view.dispatch(
            editor.state.tr.replaceWith(
              block.pos,
              block.pos + block.node.nodeSize,
              editor.schema.nodes.paragraph.create(null, [
                editor.schema.nodes.wikiLink.create({ target: stem, heading: null, alias: null }),
              ]),
            ),
          );
          props.onToast(tr(props.lang, "已转换为页面", "Turned into page"), "success");
        } catch (err) {
          props.onToast(err instanceof Error ? err.message : "Failed", "error");
        }
      })();
    },
    onMoveTo: (block) => {
      setMoveQuery("");
      setMoveTo(block);
    },
  };

  const blockFromCoords = (x: number, y: number): BlockRef | null => {
    const found = editor.view.posAtCoords({ left: x, top: y });
    if (!found) return currentBlock(editor);
    return blockAt(editor, found.pos) ?? currentBlock(editor);
  };

  return (
    <div
      className="tiptap-wrap"
      ref={wrapRef}
      onContextMenu={(event) => {
        const block = blockFromCoords(event.clientX, event.clientY);
        if (block) setContextBlock(block);
      }}
      onPointerDown={(event) => {
        if (event.pointerType !== "touch") return;
        const { clientX: x, clientY: y } = event;
        longPressRef.current = {
          x,
          y,
          timer: window.setTimeout(() => {
            const block = blockFromCoords(x, y);
            if (block) {
              selectBlock(editor, block.pos);
              setContextBlock(block);
              wrapRef.current?.dispatchEvent(
                new MouseEvent("contextmenu", { bubbles: true, clientX: x, clientY: y }),
              );
            }
          }, 550),
        };
      }}
      onPointerMove={(event) => {
        const press = longPressRef.current;
        if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) {
          window.clearTimeout(press.timer);
          longPressRef.current = null;
        }
      }}
      onPointerUp={() => {
        if (longPressRef.current) window.clearTimeout(longPressRef.current.timer);
        longPressRef.current = null;
      }}
      onPointerCancel={() => {
        if (longPressRef.current) window.clearTimeout(longPressRef.current.timer);
        longPressRef.current = null;
      }}
    >
      <DragHandle
        editor={editor}
        nested
        className="mica-drag-handle"
        onNodeChange={({ node, pos }) => {
          setHoverBlock(node ? { pos, node: node as never } : null);
          if (node) {
            const offset = firstLineBaselineOffset(editor, pos);
            setHandleOffset((current) => (Math.abs(current - offset) > 0.5 ? offset : current));
          }
        }}
      >
        <span
          className="mica-handle-tools"
          style={{ transform: `translateY(${handleOffset}px)` }}
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="mica-handle-btn h-6 w-[22px] text-muted-foreground transition-[background-color,color,transform] motion-safe:active:scale-90"
                aria-label={tr(props.lang, "插入块", "Insert block")}
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => {
                  const block = hoverBlock ?? currentBlock(editor);
                  if (block) {
                    insertParagraphAfter(editor, block, event.altKey);
                    editor.chain().focus().insertContent("/").run();
                  }
                }}
              >
                <Plus className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={6}>
              {tr(props.lang, "在下方插入块（Alt+点击在上方）", "Insert block below (Alt+click above)")}
            </TooltipContent>
          </Tooltip>
          <DropdownMenu open={handleMenuOpen} onOpenChange={setHandleMenuOpen}>
            <Tooltip>
              <TooltipTrigger asChild>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="mica-handle-btn mica-grip h-6 w-[22px] text-muted-foreground transition-[background-color,color,transform] motion-safe:active:scale-90"
                    aria-label={tr(props.lang, "块菜单", "Block menu")}
                  >
                    <GripVertical className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={6}>
                {tr(props.lang, "拖拽排序，点击打开块菜单", "Drag to reorder, click for block menu")}
              </TooltipContent>
            </Tooltip>
            <DropdownMenuContent align="start" side="bottom">
              {(hoverBlock ?? currentBlock(editor)) && (
                <BlockMenuItems
                  editor={editor}
                  block={(hoverBlock ?? currentBlock(editor)) as BlockRef}
                  ctx={ctx}
                  actions={actions}
                  variant="dropdown"
                />
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </span>
      </DragHandle>

      <FloatingMenu editor={editor} className="mica-floating-plus">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="mica-floating-plus-btn h-6 w-[22px] text-muted-foreground transition-[background-color,color,transform] motion-safe:active:scale-90"
              aria-label={tr(props.lang, "插入块", "Insert block")}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => editor.chain().focus().insertContent("/").run()}
            >
              <Plus className="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={6}>
            {tr(props.lang, "插入块", "Insert block")}
          </TooltipContent>
        </Tooltip>
      </FloatingMenu>

      <BubbleMenu
        editor={editor}
        shouldShow={({ editor: ed }) => selectionMenuShouldShow(ed)}
        options={{ placement: "top", offset: 8 }}
      >
        <SelectionToolbar editor={editor} ctx={ctx} />
      </BubbleMenu>

      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div>
            <EditorContent editor={editor} />
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          {(contextBlock ?? currentBlock(editor)) && (
            <BlockMenuItems
              editor={editor}
              block={(contextBlock ?? currentBlock(editor)) as BlockRef}
              ctx={ctx}
              actions={actions}
              variant="context"
            />
          )}
        </ContextMenuContent>
      </ContextMenu>

      <TableOverlay editor={editor} ctx={ctx} wrapRef={wrapRef} />
      <MobileToolbar editor={editor} ctx={ctx} />

      <Dialog open={sourceEdit !== null} onOpenChange={(open) => !open && setSourceEdit(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tr(props.lang, "源码编辑此块", "Edit block source")}</DialogTitle>
            <DialogDescription>
              {tr(props.lang, "Markdown 原文，确认后解析回块。", "Raw Markdown; parsed back into a block on confirm.")}
            </DialogDescription>
          </DialogHeader>
          <Textarea
            className="mica-source-textarea mono min-h-0 resize-y text-[13.5px] leading-[1.6]"
            value={sourceEdit?.draft ?? ""}
            rows={Math.max(4, (sourceEdit?.draft.split("\n").length ?? 4) + 1)}
            aria-label={tr(props.lang, "块 Markdown 源码", "Block Markdown source")}
            onChange={(event) =>
              setSourceEdit((current) => (current ? { ...current, draft: event.target.value } : current))
            }
            onKeyDown={(event) => event.stopPropagation()}
          />
          <DialogFooter>
            <Button type="button" variant="ghost" className="transition-transform motion-safe:active:scale-95" onClick={() => setSourceEdit(null)}>
              {tr(props.lang, "取消", "Cancel")}
            </Button>
            <Button
              type="button"
              className="transition-transform motion-safe:active:scale-95"
              onClick={() => {
                if (sourceEdit) {
                  replaceBlockWithMarkdown(editor, sourceEdit.block, sourceEdit.draft);
                }
                setSourceEdit(null);
              }}
            >
              {tr(props.lang, "确定", "Done")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={moveTo !== null} onOpenChange={(open) => !open && setMoveTo(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tr(props.lang, "移动块到笔记", "Move block to note")}</DialogTitle>
            <DialogDescription>
              {tr(props.lang, "块将追加到目标笔记末尾并从本文移除。", "The block is appended to the target note and removed here.")}
            </DialogDescription>
          </DialogHeader>
          <Input
            autoFocus
            className="mica-move-input"
            value={moveQuery}
            placeholder={tr(props.lang, "搜索笔记", "Search notes")}
            aria-label={tr(props.lang, "搜索笔记", "Search notes")}
            onChange={(event) => setMoveQuery(event.target.value)}
          />
          <div className="mica-move-list">
            {props.allNotes
              .filter((note) => note.path !== props.notePath)
              .filter(
                (note) =>
                  !moveQuery ||
                  note.title.toLowerCase().includes(moveQuery.toLowerCase()) ||
                  note.path.toLowerCase().includes(moveQuery.toLowerCase()),
              )
              .slice(0, 12)
              .map((note) => (
                <Button
                  key={note.path}
                  type="button"
                  variant="ghost"
                  className="h-auto w-full justify-between px-2.5 py-2 font-normal transition-transform motion-safe:active:scale-[0.99]"
                  onClick={() => {
                    if (!moveTo) return;
                    const markdown = blockMarkdown(editor, moveTo);
                    void apiClient
                      .patchNote(note.path, { append: `\n${markdown}\n` })
                      .then(() => {
                        deleteBlock(editor, moveTo);
                        setMoveTo(null);
                        props.onToast(tr(props.lang, "已移动", "Moved"), "success");
                      })
                      .catch((err: unknown) =>
                        props.onToast(err instanceof Error ? err.message : "Failed", "error"),
                      );
                  }}
                >
                  <span>{note.title}</span>
                  <span className="mono">{note.path}</span>
                </Button>
              ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
