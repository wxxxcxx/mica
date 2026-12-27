// Extension assembly for the Tiptap editor (ADR 0019). Kept separate from
// the React component so the round-trip / missing-node tests can build the
// very same schema without mounting an editor.
import type { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { Markdown } from "@tiptap/markdown";
import { TableKit } from "@tiptap/extension-table";
import { Highlight } from "@tiptap/extension-highlight";
import { Placeholder } from "@tiptap/extension-placeholder";
import { FileHandler } from "@tiptap/extension-file-handler";
import { tr, type Lang } from "@/lib/i18n";
import type { Prefs } from "@/lib/prefs";
import type { AttachmentInfo, NoteSummary } from "@/lib/types";
import {
  MicaHardBreak,
  MicaLink,
  makeBlockMath,
  makeBulletList,
  makeCallout,
  makeCompletion,
  makeInlineMath,
  makeLinkCard,
  makeListItem,
  makeMicaImage,
  makeToc,
  makeTaskItem,
  makeTagDecoration,
  makeTaskList,
  makeWikiEmbed,
  makeWikiLink,
  type CtxRef,
} from "./extensions";
import { makeCodeBlock } from "./codeview";
import { makeSlash } from "./menus";
import { makeFoldExtension } from "./missing";
import { makeBlockRangeExtension } from "./selection";
import { BlockKeys } from "./keymap";
import { lowlight } from "./languages";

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

export function buildExtensions(props: TiptapEditorProps, ctxRef: CtxRef) {
  return [
    StarterKit.configure({
      underline: false,
      link: false,
      codeBlock: false,
      hardBreak: false,
      // Mica wrappers below fix empty-task / block-atom / rule
      // round-trips in the stock list markdown handlers.
      bulletList: false,
      listItem: false,
    }),
    Markdown.configure({ indentation: { style: "space", size: 2 } }),
    MicaHardBreak,
    MicaLink.configure({ openOnClick: false, autolink: true }),
    TableKit.configure({ table: { resizable: false } }),
    makeBulletList(),
    makeListItem(),
    makeTaskList(),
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
    // Block-range selection decorations built on the official
    // NodeRangeSelection (see ./selection); BlockKeys below owns the
    // keyboard shortcuts for it.
    makeBlockRangeExtension(),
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
