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
  makeLinkCard,
  makeMicaImage,
  makeToc,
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
import { FoldOverlay, ListItemOverlay } from "./overlays";
import {
  makeFoldExtension,
  makeMultiExtension,
  multiPluginKey,
  multiSpan,
  topLevelBlocks,
  topLevelBoundary,
} from "./missing";
import {
  blockAt,
  blockMarkdown,
  currentBlock,
  deleteBlock,
  duplicateBlock,
  insertParagraphAfter,
  moveBlock,
  replaceBlockWithMarkdown,
  revalidateBlock,
  selectBlock,
  setOrderedStart,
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
        if (multiPluginKey.getState(editor.state)) {
          editor.view.dispatch(editor.state.tr.setMeta(multiPluginKey, null));
          return true;
        }
        const block = currentBlock(editor);
        if (!block) return false;
        return selectBlock(editor, block.pos);
      },
      "Shift-ArrowDown": () => expandMulti(editor, 1),
      "Shift-ArrowUp": () => expandMulti(editor, -1),
      "Mod-k": () => {
        window.dispatchEvent(new CustomEvent("mica:link-editor"));
        return true;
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
        const span = multiSpan(editor.state.doc, multiPluginKey.getState(editor.state) ?? null);
        if (span && span.blocks.length > 1) {
          const slice = editor.state.doc.slice(span.from, span.to);
          editor.view.dispatch(editor.state.tr.insert(span.to, slice.content));
          return true;
        }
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
      Delete: () => deleteSelected(editor),
      Backspace: () => deleteSelected(editor),
    };
  },
});

function expandMulti(editor: Editor, direction: -1 | 1): boolean {
  // Only from block-selection mode; plain Shift+Arrow text selection
  // must keep working while editing text.
  const active = multiPluginKey.getState(editor.state);
  if (!active && !(editor.state.selection instanceof NodeSelection)) return false;
  const blocks = topLevelBlocks(editor.state.doc);
  if (!blocks.length) return false;
  const current = multiPluginKey.getState(editor.state) ?? null;
  const anchorBlock = currentBlock(editor);
  if (!anchorBlock) return false;
  const anchor = current?.anchor ?? anchorBlock.pos;
  const focus = current?.focus ?? anchorBlock.pos;
  const index = blocks.findIndex((b) => b.pos === focus);
  const next = blocks[index + direction];
  if (!next) return true; // clamp at document edge, still consume
  const range = { anchor, focus: next.pos };
  const tr = editor.state.tr.setMeta(multiPluginKey, range);
  const span = multiSpan(editor.state.doc, range);
  if (span) {
    try {
      tr.setSelection(
        TextSelection.create(tr.doc, span.from + 1, Math.max(span.from + 1, span.to - 1)),
      );
    } catch {
      // Atom blocks at the edges: decoration alone shows the range.
    }
  }
  editor.view.dispatch(tr);
  return true;
}

function deleteSelected(editor: Editor): boolean {
  const span = multiSpan(editor.state.doc, multiPluginKey.getState(editor.state) ?? null);
  if (span && span.blocks.length > 1) {
    const tr = editor.state.tr.delete(span.from, span.to);
    tr.setMeta(multiPluginKey, null);
    if (tr.doc.childCount === 0) tr.insert(0, editor.schema.nodes.paragraph.create());
    editor.view.dispatch(tr);
    editor.view.focus();
    return true;
  }
  const { selection } = editor.state;
  if (!(selection instanceof NodeSelection)) return false;
  deleteBlock(editor, { pos: selection.from, node: selection.node });
  return true;
}

function applyLink(editor: Editor, href: string) {
  if (editor.state.selection.empty && !editor.isActive("link")) {
    editor.chain().focus().insertContent({
      type: "text",
      text: href,
      marks: [{ type: "link", attrs: { href } }],
    }).run();
  } else {
    editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
  }
}

/**
 * Vertical offset that centres the 24px drag handle on the first line's
 * glyphs. Measured from the live text range (not estimated from
 * line-height/baseline ratios, which sat ~5px too low); empty blocks
 * fall back to padding + half line-height. Overlay-only.
 */
function firstLineBaselineOffset(editor: Editor, pos: number): number {
  const dom = editor.view.nodeDOM(pos);
  if (!(dom instanceof HTMLElement)) return 0;
  const domTop = dom.getBoundingClientRect().top;
  const walker = document.createTreeWalker(dom, NodeFilter.SHOW_TEXT);
  let textNode = walker.nextNode();
  while (textNode && !textNode.textContent?.trim()) textNode = walker.nextNode();
  if (textNode) {
    const range = document.createRange();
    range.selectNodeContents(textNode);
    const rect = range.getClientRects()[0];
    if (rect) {
      const centre = rect.top + rect.height / 2 - domTop;
      return Math.max(0, Math.min(56, Math.round(centre - 12)));
    }
  }
  const el = dom.matches("p, h1, h2, h3, h4, h5, h6, li, blockquote")
    ? dom
    : dom.querySelector<HTMLElement>("p, h1, h2, h3, h4, h5, h6, pre, li, td, th");
  if (!el) return 0;
  const style = getComputedStyle(el);
  const fontSize = parseFloat(style.fontSize) || 16;
  const lineHeight = parseFloat(style.lineHeight) || fontSize * 1.72;
  const paddingTop = parseFloat(style.paddingTop) || 0;
  const centre =
    el.getBoundingClientRect().top - domTop + paddingTop + lineHeight / 2;
  return Math.max(0, Math.min(56, Math.round(centre - 12)));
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
    makeLinkCard(ctxRef),
    makeToc(ctxRef),
    makeCallout(ctxRef),
    makeFoldExtension(),
    makeMultiExtension(),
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
  const [templates, setTemplates] = useState<{ name: string; description?: string }[]>([]);
  const [orderedStart, setOrderedStartState] = useState<{ block: BlockRef; value: string } | null>(null);
  const [captionEdit, setCaptionEdit] = useState<{ pos: number; kind: "image" | "wikiEmbed"; value: string } | null>(null);
  const [linkEdit, setLinkEdit] = useState<string | null>(null);
  const replaceImageRef = useRef<{ pos: number; kind: "image" | "wikiEmbed" } | null>(null);
  const replaceFileRef = useRef<HTMLInputElement>(null);
  const altDragRef = useRef<{ pos: number; node: BlockRef["node"]; before: string } | null>(null);
  const longPressRef = useRef<{ timer: number; x: number; y: number } | null>(null);
  const handleMenuOpenRef = useRef(false);
  handleMenuOpenRef.current = handleMenuOpen;
  const contextTriggerRef = useRef<HTMLDivElement>(null);
  useEffect(
    () => () => {
      if (longPressRef.current) window.clearTimeout(longPressRef.current.timer);
      longPressRef.current = null;
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    void apiClient.templates()
      .then((items) => { if (!cancelled) setTemplates(items.map((t) => ({ name: t.name, description: t.description }))); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, []);

  const ctxRef = useRef<EditorCtx>(null as unknown as EditorCtx);
  ctxRef.current = {
    lang: props.lang,
    notePath: props.notePath,
    templates,
    loadTemplateContent: async (name) => {
      try {
        const detail = await apiClient.template(name);
        return detail.content;
      } catch {
        return null;
      }
    },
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
        handlePaste: (view, event) => {
          const text = event.clipboardData?.getData("text/plain") ?? "";
          if (!text || !editor) return false;
          // Never hijack paste inside a code block: TSV/Markdown there
          // is literal code text.
          const { $from } = view.state.selection;
          for (let depth = $from.depth; depth > 0; depth -= 1) {
            if ($from.node(depth).type.name === "codeBlock") return false;
          }
          if (text.includes("\t") && text.trim().includes("\n")) {
            const rows = text.trim().split(/\r?\n/).map((line) => line.split("\t"));
            const width = rows[0].length;
            // Only a rectangular TSV grid is a table; ragged tabbed
            // text (code, logs) pastes as-is.
            if (width < 2 || rows.some((row) => row.length !== width)) return false;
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
    if (!editor || editor.isDestroyed) return;
    if (emittedRef.current === props.value) return;
    if (editor.getMarkdown() === props.value.replace(/\n$/, "")) return;
    emittedRef.current = props.value;
    editor.commands.setContent(props.value, { contentType: "markdown", emitUpdate: false });
  }, [editor, props.value]);

  useEffect(() => {
    if (!editor) return;
    const open = () => {
      if (editor.isActive("codeBlock")) return;
      if (editor.state.selection.empty && editor.isActive("link")) {
        editor.chain().focus().extendMarkRange("link").run();
      }
      setLinkEdit(String(editor.getAttributes("link").href ?? ""));
    };
    window.addEventListener("mica:link-editor", open);
    return () => window.removeEventListener("mica:link-editor", open);
  }, [editor]);

  // The drag handle lives in the lane left of the text, outside the
  // ProseMirror DOM. The plugin only tracks mousemove inside the doc
  // and hides on mouseleave, so moving into the lane (or approaching
  // from it) made the handle vanish before it could be clicked.
  // Forward lane hover as a synthetic in-doc mousemove at the same Y
  // so the plugin shows/repositions the handle for that block, and
  // hide it again once the pointer leaves lane + doc entirely.
  useEffect(() => {
    if (!editor) return;
    let laneShown = false;
    const onMove = (event: MouseEvent) => {
      if (editor.isDestroyed || !editor.isEditable || handleMenuOpenRef.current) return;
      const dom = editor.view.dom;
      const rect = dom.getBoundingClientRect();
      const inDocY = event.clientY >= rect.top && event.clientY <= rect.bottom;
      const inLane =
        inDocY && event.clientX < rect.left && event.clientX >= rect.left - 104;
      if (inLane) {
        laneShown = true;
        dom.dispatchEvent(
          new MouseEvent("mousemove", {
            bubbles: true,
            clientX: rect.left + 10,
            clientY: event.clientY,
          }),
        );
      } else if (
        laneShown &&
        !(inDocY && event.clientX >= rect.left && event.clientX <= rect.right)
      ) {
        laneShown = false;
        dom.dispatchEvent(
          new MouseEvent("mouseleave", {
            clientX: event.clientX,
            clientY: event.clientY,
          }),
        );
      }
    };
    document.addEventListener("mousemove", onMove);
    return () => document.removeEventListener("mousemove", onMove);
  }, [editor]);

  if (!editor) return <div className="tiptap-wrap" style={{ minHeight: 240 }} />;

  const actions: BlockMenuActions = {
    onSourceEdit: (block) =>
      setSourceEdit({ block, draft: blockMarkdown(editor, block) }),
    onConvertToPage: (block) => {
      void (async () => {
        let createdPath: string | null = null;
        try {
          const markdown = blockMarkdown(editor, block);
          const firstLine = markdown.split("\n")[0].replace(/^#+\s*/, "").trim();
          const created = await apiClient.createNote({
            title: firstLine.slice(0, 60) || tr(props.lang, "未命名", "Untitled"),
            body: `${markdown}\n`,
          });
          createdPath = created.path;
          // The block may have moved or been edited while the request
          // was in flight; replacing at the stale pos would destroy a
          // different block. Roll the new page back instead.
          const fresh = revalidateBlock(editor, block);
          if (!fresh) {
            await apiClient.deleteNote(created.path).catch(() => undefined);
            props.onToast(
              tr(
                props.lang,
                "块已变化，已取消转换（新建页面已删除）",
                "Block changed; conversion cancelled and the new page removed",
              ),
              "error",
            );
            return;
          }
          const stem = (created.path.split("/").pop() ?? created.path).replace(/\.md$/i, "");
          const stemTaken = propsRef.current.allNotes.some(
            (note) =>
              note.path !== created.path &&
              (note.path.split("/").pop() ?? "").replace(/\.md$/i, "").toLowerCase() ===
                stem.toLowerCase(),
          );
          const target = stemTaken ? created.path.replace(/\.md$/i, "") : stem;
          editor.view.dispatch(
            editor.state.tr.replaceWith(
              fresh.pos,
              fresh.pos + fresh.node.nodeSize,
              editor.schema.nodes.paragraph.create(null, [
                editor.schema.nodes.wikiLink.create({ target, heading: null, alias: null }),
              ]),
            ),
          );
          props.onToast(tr(props.lang, "已转换为页面", "Turned into page"), "success");
        } catch (err) {
          props.onToast(
            createdPath
              ? tr(
                  props.lang,
                  `转换失败，新建页面保留在 ${createdPath}`,
                  `Conversion failed; new page kept at ${createdPath}`,
                )
              : err instanceof Error
                ? err.message
                : "Failed",
            "error",
          );
        }
      })();
    },
    onMoveTo: (block) => {
      setMoveQuery("");
      setMoveTo(block);
    },
    onOrderedStart: (block) =>
      setOrderedStartState({ block, value: String(block.node.attrs.start ?? 1) }),
    onImageCaption: (pos, kind, current) => setCaptionEdit({ pos, kind, value: current }),
    onReplaceImage: (pos, kind) => {
      replaceImageRef.current = { pos, kind };
      replaceFileRef.current?.click();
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
        if (longPressRef.current) window.clearTimeout(longPressRef.current.timer);
        longPressRef.current = {
          x,
          y,
          timer: window.setTimeout(() => {
            longPressRef.current = null;
            const block = blockFromCoords(x, y);
            if (block) {
              selectBlock(editor, block.pos);
              setContextBlock(block);
              // Dispatch on the ContextMenu trigger itself: Radix
              // listens there, and an event on the wrapper only
              // bubbles away from the trigger, never reaching it.
              contextTriggerRef.current?.dispatchEvent(
                new MouseEvent("contextmenu", {
                  bubbles: true,
                  cancelable: true,
                  clientX: x,
                  clientY: y,
                }),
              );
            }
          }, 550),
        };
      }}
      onPointerLeave={() => {
        if (longPressRef.current) window.clearTimeout(longPressRef.current.timer);
        longPressRef.current = null;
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
      onDragStart={(event) => {
        // Alt+drag copies instead of moving (doc §3): snapshot the block;
        // after PM's move-drop lands, restore the original in place.
        if (!event.altKey) return;
        const block = hoverBlock ?? currentBlock(editor);
        if (block) {
          altDragRef.current = { pos: block.pos, node: block.node, before: editor.getMarkdown() };
        }
      }}
      onDrop={() => {
        const drag = altDragRef.current;
        altDragRef.current = null;
        if (!drag) return;
        window.setTimeout(() => {
          if (editor.getMarkdown() === drag.before) return; // cancelled / no move
          const at = topLevelBoundary(editor.state.doc, drag.pos);
          editor.view.dispatch(editor.state.tr.insert(at, drag.node));
        }, 0);
      }}
      onDragEnd={() => { altDragRef.current = null; }}
    >
      <DragHandle
        editor={editor}
        className="mica-drag-handle"
        onNodeChange={({ node, pos }) => {
          // No `nested`: the handle, its drag, and the block menu all
          // operate on the same top-level block. Normalise defensively
          // so a nested pos can never leak into blockops; the baseline
          // offset is measured on that same top-level block.
          const block = node ? blockAt(editor, pos) : null;
          setHoverBlock(block);
          if (block) {
            const offset = firstLineBaselineOffset(editor, block.pos);
            setHandleOffset((current) => (Math.abs(current - offset) > 0.5 ? offset : current));
          }
        }}
      >
        <span
          className={
            hoverBlock?.node.type.name === "heading"
              ? "mica-handle-tools mica-handle-tools-foldable"
              : "mica-handle-tools"
          }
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
              aria-label={tr(props.lang, "插入块（点击选择块类型）", "Insert block (click to choose a type)")}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => editor.chain().focus().insertContent("/").run()}
            >
              <Plus className="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={6}>
            {tr(props.lang, "插入块（点击选择块类型）", "Insert block (click to choose a type)")}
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
          <div ref={contextTriggerRef}>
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
      <FoldOverlay key={props.notePath} editor={editor} ctx={ctx} wrapRef={wrapRef} />
      <ListItemOverlay editor={editor} ctx={ctx} wrapRef={wrapRef} />
      <MobileToolbar editor={editor} ctx={ctx} />
      <input
        ref={replaceFileRef}
        type="file"
        accept="image/*"
        hidden
        aria-label={tr(props.lang, "替换图片", "Replace image")}
        onChange={(event) => {
          const file = event.target.files?.[0];
          const target = replaceImageRef.current;
          event.target.value = "";
          if (!file || !target) return;
          void props.uploadFiles([file]).then((paths) => {
            if (!paths[0]) return;
            const node = editor.state.doc.nodeAt(target.pos);
            if (!node) return;
            editor.view.dispatch(
              editor.state.tr.setNodeMarkup(target.pos, undefined, {
                ...node.attrs,
                ...(target.kind === "image" ? { src: paths[0] } : { target: paths[0] }),
              }),
            );
          });
        }}
      />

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
                if (!sourceEdit) return;
                if (replaceBlockWithMarkdown(editor, sourceEdit.block, sourceEdit.draft)) {
                  setSourceEdit(null);
                } else {
                  // Keep the dialog (and the draft) instead of silently
                  // discarding it when the block changed underneath.
                  props.onToast(
                    tr(props.lang, "块已变化，未应用源码编辑", "Block changed; source edit not applied"),
                    "error",
                  );
                }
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
                    const captured = moveTo;
                    void (async () => {
                      const fresh = revalidateBlock(editor, captured);
                      if (!fresh) {
                        setMoveTo(null);
                        props.onToast(
                          tr(props.lang, "块已变化，已取消移动", "Block changed; move cancelled"),
                          "error",
                        );
                        return;
                      }
                      const markdown = blockMarkdown(editor, fresh);
                      const appended = `\n${markdown}\n`;
                      try {
                        await apiClient.patchNote(note.path, { append: appended });
                      } catch (err) {
                        props.onToast(err instanceof Error ? err.message : "Failed", "error");
                        return;
                      }
                      // Re-check after the await: if the block changed
                      // meanwhile, deleting it would lose the new text
                      // while a copy already landed in the target.
                      // Roll the appended copy back instead.
                      if (!deleteBlock(editor, fresh)) {
                        let rolledBack = false;
                        try {
                          const detail = await apiClient.note(note.path);
                          if (detail.content.endsWith(appended)) {
                            const restored = detail.content.slice(
                              0,
                              detail.content.length - appended.length,
                            );
                            await apiClient.patchNote(note.path, {
                              body: stripFrontmatter(restored),
                              expected_hash: detail.content_hash,
                            });
                            rolledBack = true;
                          }
                        } catch {
                          rolledBack = false;
                        }
                        setMoveTo(null);
                        props.onToast(
                          rolledBack
                            ? tr(
                                props.lang,
                                "块已变化，已取消移动并回滚目标笔记",
                                "Block changed; move cancelled and target rolled back",
                              )
                            : tr(
                                props.lang,
                                `块已变化，副本已追加到 ${note.path}，请手动处理`,
                                `Block changed; a copy was appended to ${note.path}, please reconcile manually`,
                              ),
                          "error",
                        );
                        return;
                      }
                      setMoveTo(null);
                      props.onToast(tr(props.lang, "已移动", "Moved"), "success");
                    })();
                  }}
                >
                  <span>{note.title}</span>
                  <span className="mono">{note.path}</span>
                </Button>
              ))}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={orderedStart !== null} onOpenChange={(open) => !open && setOrderedStartState(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tr(props.lang, "有序列表起始编号", "Ordered list start number")}</DialogTitle>
            <DialogDescription>{tr(props.lang, "首项编号写入 Markdown（如 3.）。", "Written as the first item number in Markdown (e.g. 3.).")}</DialogDescription>
          </DialogHeader>
          <input
            autoFocus
            type="number"
            min={0}
            max={9999}
            className="mica-move-input"
            value={orderedStart?.value ?? "1"}
            aria-label={tr(props.lang, "起始编号", "Start number")}
            onChange={(event) => setOrderedStartState((cur) => (cur ? { ...cur, value: event.target.value } : cur))}
            onKeyDown={(event) => event.stopPropagation()}
          />
          <DialogFooter>
            <button type="button" className="btn btn-ghost" onClick={() => setOrderedStartState(null)}>{tr(props.lang, "取消", "Cancel")}</button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                if (orderedStart) setOrderedStart(editor, orderedStart.block, Number(orderedStart.value));
                setOrderedStartState(null);
              }}
            >
              {tr(props.lang, "确定", "Done")}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={captionEdit !== null} onOpenChange={(open) => !open && setCaptionEdit(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tr(props.lang, "图片图注", "Image caption")}</DialogTitle>
            <DialogDescription>{tr(props.lang, "借 alt / 嵌入别名保存。", "Stored in alt / embed alias.")}</DialogDescription>
          </DialogHeader>
          <input
            autoFocus
            className="mica-move-input"
            value={captionEdit?.value ?? ""}
            aria-label={tr(props.lang, "图注", "Caption")}
            onChange={(event) => setCaptionEdit((cur) => (cur ? { ...cur, value: event.target.value } : cur))}
            onKeyDown={(event) => event.stopPropagation()}
          />
          <DialogFooter>
            <button type="button" className="btn btn-ghost" onClick={() => setCaptionEdit(null)}>{tr(props.lang, "取消", "Cancel")}</button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                if (captionEdit) {
                  const node = editor.state.doc.nodeAt(captionEdit.pos);
                  if (node) {
                    editor.view.dispatch(
                      editor.state.tr.setNodeMarkup(captionEdit.pos, undefined, {
                        ...node.attrs,
                        ...(captionEdit.kind === "image"
                          ? { alt: captionEdit.value.trim() }
                          : { caption: captionEdit.value.trim() }),
                      }),
                    );
                  }
                }
                setCaptionEdit(null);
              }}
            >
              {tr(props.lang, "确定", "Done")}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={linkEdit !== null} onOpenChange={(open) => !open && setLinkEdit(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tr(props.lang, "链接", "Link")}</DialogTitle>
            <DialogDescription>{tr(props.lang, "输入 URL，或选择笔记插入双链。", "Enter a URL, or pick a note for a wiki link.")}</DialogDescription>
          </DialogHeader>
          <input
            autoFocus
            className="mica-move-input"
            value={linkEdit ?? ""}
            placeholder="https://…"
            aria-label={tr(props.lang, "链接 URL", "Link URL")}
            onChange={(event) => setLinkEdit(event.target.value)}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Enter" && linkEdit?.trim()) {
                applyLink(editor, linkEdit.trim());
                setLinkEdit(null);
              }
            }}
          />
          <div className="mica-move-list">
            {props.allNotes
              .filter((note) => {
                const stem = (note.path.split("/").pop() ?? "").replace(/\.md$/i, "");
                return !linkEdit || stem.toLowerCase().includes(linkEdit.toLowerCase()) || note.title.toLowerCase().includes(linkEdit.toLowerCase());
              })
              .slice(0, 6)
              .map((note) => {
                const stem = (note.path.split("/").pop() ?? "").replace(/\.md$/i, "");
                return (
                  <button
                    key={note.path}
                    type="button"
                    onClick={() => {
                      const { from, to } = editor.state.selection;
                      const label = editor.state.doc.textBetween(from, to);
                      const chain = editor.chain().focus();
                      if (from !== to) chain.deleteRange({ from, to });
                      chain.insertContent({
                        type: "wikiLink",
                        attrs: { target: stem, heading: null, alias: label && label !== stem ? label : null },
                      }).run();
                      setLinkEdit(null);
                    }}
                  >
                    <span>[[{stem}]]</span>
                    <span className="mono">{note.path}</span>
                  </button>
                );
              })}
          </div>
          <DialogFooter>
            {editor.isActive("link") && (
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  editor.chain().focus().extendMarkRange("link").unsetLink().run();
                  setLinkEdit(null);
                }}
              >
                {tr(props.lang, "移除链接", "Remove link")}
              </button>
            )}
            <button type="button" className="btn btn-ghost" onClick={() => setLinkEdit(null)}>{tr(props.lang, "取消", "Cancel")}</button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                if (linkEdit?.trim()) applyLink(editor, linkEdit.trim());
                setLinkEdit(null);
              }}
            >
              {tr(props.lang, "确定", "Done")}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
