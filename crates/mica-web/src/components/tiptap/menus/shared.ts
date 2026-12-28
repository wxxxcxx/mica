// Helpers shared by the editor menu subsystems (block menu,
// selection bubble, slash menu, mobile toolbar, link hover).
import { type Editor } from "@tiptap/core";
import { tr } from "@/lib/i18n";
import { turnIntoBlocks, type BlockRef, type TurnIntoId } from "../blockops";
import type { EditorHost } from "../host";
import { insertPaste } from "../paste";

export const TURN_INTO: { id: TurnIntoId; zh: string; en: string }[] = [
  { id: "p", zh: "段落", en: "Paragraph" },
  { id: "h1", zh: "标题 1", en: "Heading 1" },
  { id: "h2", zh: "标题 2", en: "Heading 2" },
  { id: "h3", zh: "标题 3", en: "Heading 3" },
  { id: "h4", zh: "标题 4", en: "Heading 4" },
  { id: "h5", zh: "标题 5", en: "Heading 5" },
  { id: "h6", zh: "标题 6", en: "Heading 6" },
  { id: "ul", zh: "无序列表", en: "Bulleted list" },
  { id: "ol", zh: "有序列表", en: "Numbered list" },
  { id: "todo", zh: "待办", en: "To-do" },
  { id: "quote", zh: "引用", en: "Quote" },
  { id: "callout", zh: "Callout", en: "Callout" },
  { id: "code", zh: "代码块", en: "Code block" },
  { id: "math", zh: "公式", en: "Equation" },
  { id: "divider", zh: "分割线", en: "Divider" },
  { id: "table", zh: "表格", en: "Table" },
];

/** Resolves true only when the text actually reached the clipboard. */
export async function copyText(text: string, host: EditorHost): Promise<boolean> {
  if (!navigator.clipboard?.writeText) {
    host.ui.toast(tr(host.session.lang, "无法访问剪贴板，请用快捷键", "Clipboard unavailable; use the shortcut"), "error");
    return false;
  }
  try {
    await navigator.clipboard.writeText(text);
    host.ui.toast(tr(host.session.lang, "已复制", "Copied"), "success");
    return true;
  } catch {
    host.ui.toast(tr(host.session.lang, "无法访问剪贴板，请用快捷键", "Clipboard unavailable; use the shortcut"), "error");
    return false;
  }
}

/** Batch turn-into with a skipped-count toast (never silent). */
export function runTurnIntoBlocks({
  editor,
  blocks,
  id,
  host,
}: {
  editor: Editor;
  blocks: BlockRef[];
  id: TurnIntoId;
  host: EditorHost;
}): void {
  const result = turnIntoBlocks(editor, blocks, id);
  if (!result) {
    host.ui.toast(
      tr(host.session.lang, "这些块无法转换为该类型", "These blocks cannot turn into that type"),
      "error",
    );
    return;
  }
  if (result.skipped > 0) {
    host.ui.toast(
      tr(
        host.session.lang,
        `已转换 ${result.converted} 个块，${result.skipped} 个无法转换已保留`,
        `Turned ${result.converted} blocks; ${result.skipped} could not convert and were kept`,
      ),
      "info",
    );
  }
}

/**
 * Paste from the system clipboard (menu entry, no keyboard event).
 * The drop point is captured up front: the clipboard read is async,
 * and pasting into a moved selection or a different note would land
 * the text in the wrong place, so either aborts with a toast.
 * Insertion honours the context (code/math = plain text, cell =
 * inline only) via the same path as Cmd/Ctrl+V. Callers supply
 * their own toast wording (block menu vs mobile table bar).
 */
export function pasteFromClipboard({
  editor,
  host,
  messages,
}: {
  editor: Editor;
  host: EditorHost;
  messages: {
    readBlocked: [zh: string, en: string];
    selectionMoved: [zh: string, en: string];
  };
}): void {
  if (!navigator.clipboard?.readText) {
    host.ui.toast(tr(host.session.lang, ...messages.readBlocked), "error");
    return;
  }
  const { from, to } = editor.state.selection;
  const notePath = host.session.notePath;
  void navigator.clipboard
    .readText()
    .then((text) => {
      if (!text || editor.isDestroyed) return;
      const now = editor.state.selection;
      if (host.session.notePath !== notePath || now.from !== from || now.to !== to) {
        host.ui.toast(tr(host.session.lang, ...messages.selectionMoved), "error");
        return;
      }
      insertPaste(editor, text, undefined, { fromMenu: true });
    })
    .catch(() => host.ui.toast(tr(host.session.lang, ...messages.readBlocked), "error"));
}
