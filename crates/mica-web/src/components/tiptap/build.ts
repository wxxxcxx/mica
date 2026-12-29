// Extension assembly for the Tiptap editor (ADR 0019). Kept separate from
// the React component so the round-trip / missing-node tests can build the
// very same schema without mounting an editor.
import type { Editor } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";
import StarterKit from "@tiptap/starter-kit";
import { Markdown } from "@tiptap/markdown";
import { TableKit } from "@tiptap/extension-table";
import { Highlight } from "@tiptap/extension-highlight";
import { Placeholder } from "@tiptap/extension-placeholder";
import { FileHandler } from "@tiptap/extension-file-handler";
import { trCurrent } from "@/lib/i18n";
import { showToast } from "@/lib/toast";
import { errorMessage } from "@/lib/errorMessage";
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
  makeOrderedList,
  makeParagraph,
  makeTable,
  makeToc,
  makeTaskItem,
  makeTagDecoration,
  makeTaskList,
  makeReadOnlyGuard,
  makeWikiEmbed,
  makeWikiLink,
} from "./extensions";
import type { EditorHostRef } from "./host";
import { makeCodeBlock } from "./elements/code-block/schema";
import { makeMermaidGuard } from "./elements/mermaid/schema";
import { makeSlash } from "./menus";
import { makeFoldExtension } from "./missing";
import { makeBlockRangeExtension } from "./selection";
import { makeTableSelectionExtension } from "./elements/table/schema";
import { makeTapModel } from "./tapmodel";
import { makeSurround } from "./surround";
import { makeBlockKeys, TabFallbackKeys } from "./keymap";
import { lowlight } from "./languages";

/** Assemble every extension against the one host seam. The ref (not a
 *  snapshot) so long-lived extension closures always reach the current
 *  note's host after a note switch. */
export function buildExtensions(hostRef: EditorHostRef) {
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
      orderedList: false,
      paragraph: false,
    }),
    Markdown.configure({ indentation: { style: "space", size: 2 } }),
    MicaHardBreak,
    MicaLink.configure({ openOnClick: false, autolink: true }),
    TableKit.configure({ table: false }),
    // Column-width drag is stock columnResizing. Widths live in the
    // cell `colwidth` attr, which Markdown tables cannot express, so
    // they are session-only: serialisation drops them and a reload
    // returns to auto widths (documented in the interaction spec).
    // cellMinWidth matches the CSS cell min-width so the wrapper's
    // horizontal scroll threshold does not move.
    makeTable().configure({ resizable: true, cellMinWidth: 76 }),
    makeParagraph(),
    makeBulletList(),
    makeOrderedList(),
    makeListItem(),
    makeTaskList(),
    makeTaskItem(hostRef).configure({ nested: true }),
    Highlight,
    makeMicaImage(hostRef),
    Placeholder.configure({
      placeholder: trCurrent("输入 / 插入块，或直接开始写…", "Type / for blocks, or just start writing…"),
    }),
    makeInlineMath(hostRef),
    makeBlockMath(hostRef),
    makeWikiEmbed(hostRef),
    makeWikiLink(hostRef),
    makeLinkCard(hostRef),
    makeToc(hostRef),
    makeCallout(hostRef),
    makeFoldExtension(),
    makeReadOnlyGuard(hostRef),
    // Block-range selection decorations built on the official
    // NodeRangeSelection (see ./selection); BlockKeys below owns the
    // keyboard shortcuts for it.
    makeBlockRangeExtension(),
    // TSV copy/cut for stock CellSelection rectangles (./elements/table/model).
    makeTableSelectionExtension(),
    // Mobile tap model: rendered blocks select first (no keyboard),
    // edit on second tap; text blocks edit on first tap (./tapmodel).
    makeTapModel(),
    // Typing a bracket/quote/backtick over a selection wraps it;
    // `[[选中]]` converts to a wiki link (./surround).
    makeSurround(),
    makeTagDecoration(hostRef),
    makeCompletion(hostRef),
    makeSlash(hostRef),
    makeCodeBlock(hostRef, lowlight),
    makeMermaidGuard(),
    makeBlockKeys(hostRef),
    // Tab fallback at priority 10: paragraph indent / swallow, only
    // after stock code/list/table/menu Tab handlers decline.
    TabFallbackKeys,
    FileHandler.configure({
      // No MIME allow-list: images embed as images, every other file
      // embeds as an attachment card (the wiki-embed NodeView renders
      // non-image targets as a file card). Filtering here used to
      // leave non-image drops with no landing spot at all.
      // consumePasteEvent: with HTML on the clipboard the stock
      // handler returns false after onPaste, and the text/html paste
      // then inserted a second copy next to the uploaded image.
      consumePasteEvent: true,
      // Via hostRef so uploads always use the current note's host
      // after a note switch.
      onPaste: (editor, files) => void insertUploaded(editor, hostRef, files),
      onDrop: (editor, files, pos) => void insertUploaded(editor, hostRef, files, pos),
    }),
  ];
}

async function insertUploaded(
  editor: Editor,
  hostRef: EditorHostRef,
  files: File[],
  pos?: number,
) {
  const host = hostRef.current;
  const notePath = host.session.notePath;
  // Anchor the insertion point and map it through every transaction
  // while the upload is in flight, so typing meanwhile cannot make
  // the embed land in (or split) a different block.
  let anchor = pos ?? editor.state.selection.from;
  const mapAnchor = ({ transaction }: { transaction: Transaction }) => {
    anchor = transaction.mapping.map(anchor);
  };
  editor.on("transaction", mapAnchor);
  try {
    const paths = await host.vault.uploadFiles(files);
    const content = paths.map((path) => `![[${path}]]`).join("\n\n");
    if (!content) return;
    // Re-validate before inserting: a note switch destroys this
    // editor (and changes host.session.notePath); inserting into the stale
    // editor would silently lose the embed, inserting into the new
    // note would corrupt it.
    if (editor.isDestroyed || hostRef.current.session.notePath !== notePath) {
      showToast(
        trCurrent(
          "已切换笔记，上传的文件未插入（可在附件中查看）",
          "Note changed; uploaded file was not inserted (see Attachments)",
        ),
        "error",
      );
      return;
    }
    const at = Math.max(0, Math.min(anchor, editor.state.doc.content.size));
    editor
      .chain()
      .focus()
      .insertContentAt(at, content, { contentType: "markdown" })
      .run();
  } catch (err) {
    showToast(errorMessage(err, "Upload failed"), "error");
  } finally {
    editor.off("transaction", mapAnchor);
  }
}
