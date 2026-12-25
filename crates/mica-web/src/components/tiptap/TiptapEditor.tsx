// Tiptap (ProseMirror) block editor — ADR 0019.
//
// Contract with EditorView: `value` is the note body Markdown (frontmatter
// already split off outside the editor). The editor only calls onChange
// after an actual document edit, so opening a note never rewrites it;
// saving stays on EditorView's existing PATCH + expected_hash CAS path.
// Whole-document canonicalisation on save is the accepted ADR 0019 trade-off.
import { useEffect, useRef } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Markdown } from "@tiptap/markdown";
import { TableKit } from "@tiptap/extension-table";
import { TaskList } from "@tiptap/extension-task-list";
import { TaskItem } from "@tiptap/extension-task-item";
import { Highlight } from "@tiptap/extension-highlight";
import { Placeholder } from "@tiptap/extension-placeholder";
import {
  MicaHardBreak,
  MicaImage,
  MicaLink,
  makeBlockMath,
  makeCallout,
  makeCompletion,
  makeInlineMath,
  makeTagDecoration,
  makeWikiEmbed,
  makeWikiLink,
  type CtxRef,
  type EditorCtx,
} from "./extensions";
import { FileHandler } from "@tiptap/extension-file-handler";
import { CodeBlockLowlight } from "@tiptap/extension-code-block-lowlight";
import { common, createLowlight } from "lowlight";
import "katex/dist/katex.min.css";
import "./tiptap.css";
import { tr, type Lang } from "@/lib/i18n";
import type { Prefs } from "@/lib/prefs";
import type { AttachmentInfo, NoteSummary } from "@/lib/types";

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

const lowlight = createLowlight(common);

export function buildExtensions(props: TiptapEditorProps, ctxRef: CtxRef) {
  return [
    StarterKit.configure({
      // Underline dropped (replication doc §5.2); Link configured below;
      // codeBlock replaced by the lowlight variant.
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
    TaskItem.configure({ nested: true }),
    Highlight,
    MicaImage,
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
    CodeBlockLowlight.configure({ lowlight }),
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
  const ctxRef = useRef<EditorCtx>({
    lang: props.lang,
    allNotes: props.allNotes,
    attachments: props.attachments,
    onWiki: props.onWiki,
    onOpenTag: props.onOpenTag,
    isWikiResolved: props.isWikiResolved,
    wikiComplete: props.prefs.wikiComplete,
  });
  ctxRef.current = {
    lang: props.lang,
    allNotes: props.allNotes,
    attachments: props.attachments,
    onWiki: props.onWiki,
    onOpenTag: props.onOpenTag,
    isWikiResolved: props.isWikiResolved,
    wikiComplete: props.prefs.wikiComplete,
  };
  // Last Markdown we emitted; external value changes that differ from it
  // (source-mode edits, reload) reset the document, our own edits don't.
  const emittedRef = useRef<string | null>(null);

  const editor = useEditor(
    {
      extensions: buildExtensions(props, ctxRef),
      content: props.value,
      contentType: "markdown",
      editorProps: {
        attributes: {
          class: "tiptap-doc",
          spellcheck: String(props.prefs.spellcheck),
        },
        handlePaste: (_view, event) => {
          const text = event.clipboardData?.getData("text/plain") ?? "";
          if (!text || !editor) return false;
          // TSV from a spreadsheet becomes a table (replication doc §8).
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

  return (
    <div className="tiptap-wrap">
      <EditorContent editor={editor} />
    </div>
  );
}
