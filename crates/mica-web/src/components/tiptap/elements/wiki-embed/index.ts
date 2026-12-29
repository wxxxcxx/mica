import { Paperclip } from "lucide-react";
import { trCurrent } from "@/lib/i18n";
import { showToast } from "@/lib/toast";
import { catalogueSlash, extraSlash, slashChain } from "../../element-framework/helpers";
import type { ElementContext, ElementDefinition } from "../../element-framework/definition";

/**
 * Slash-menu upload entry: pick files, upload them, and embed the
 * stored paths at the slash range. The range is mapped through
 * every transaction while the upload is in flight (typing meanwhile
 * must not move the landing spot into another block), and a note
 * switch aborts the insert instead of embedding into the new note.
 * Cancelling the picker leaves the slash text untouched.
 */
function runSlashUpload(ctx: ElementContext) {
  const { editor, hostRef } = ctx;
  const range = ctx.range ?? { from: 0, to: 0 };
  if (!hostRef) return;
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = true;
  input.setAttribute("aria-label", trCurrent("上传附件", "Upload attachment"));
  input.onchange = () => {
    const files = [...(input.files ?? [])];
    if (files.length === 0) return;
    const notePath = hostRef.current.session.notePath;
    let anchor = { ...range };
    const mapAnchor = ({
      transaction,
    }: {
      transaction: import("@tiptap/pm/state").Transaction;
    }) => {
      anchor = {
        from: transaction.mapping.map(anchor.from),
        to: transaction.mapping.map(anchor.to),
      };
    };
    editor.on("transaction", mapAnchor);
    void hostRef.current.vault
      .uploadFiles(files)
      .then((paths) => {
        if (paths.length === 0) return;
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
        const content = paths.map((path) => ({
          type: "wikiEmbed",
          attrs: { target: path, alias: null, caption: "", width: null, height: null },
        }));
        editor.chain().focus().deleteRange(anchor).insertContent(content).run();
      })
      .catch((err: unknown) =>
        showToast(err instanceof Error ? err.message : "Upload failed", "error"),
      )
      .finally(() => editor.off("transaction", mapAnchor));
  };
  input.click();
}

export const wikiEmbedElement: ElementDefinition = {
  type: "wikiEmbed",
  label: { zh: "附件", en: "Attachment" },
  icon: Paperclip,
  click: "two-stage",
  slash: [
    catalogueSlash({
      id: "attachment", group: "insert",
      label: { zh: "附件", en: "Attachment" },
      desc: { zh: "插入附件引用", en: "Insert an attachment reference" },
      md: "![[]]", kwZh: "附件 文件 上传 图片", kwEn: "attachment file upload image",
      order: 16,
      insert: (ctx) => { slashChain(ctx).insertContent("![[").run(); },
    }),
    extraSlash({
      id: "file", group: "insert",
      label: { zh: "文件块", en: "File block" },
      order: 4,
      matchWords: ["file", "文件"],
      insert: (ctx) => { slashChain(ctx).insertContent("![[").run(); },
    }),
    extraSlash({
      id: "upload", group: "insert",
      label: { zh: "上传附件", en: "Upload attachment" },
      order: 5,
      matchWords: ["upload", "上传", "attachment", "附件", "image", "图片"],
      insert: runSlashUpload,
    }),
  ],
};
