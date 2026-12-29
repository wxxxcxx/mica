// Helpers shared by the editor menu subsystems (block menu,
// selection bubble, slash menu, mobile toolbar, link hover).
import { type Editor } from "@tiptap/core";
import { trCurrent } from "@/lib/i18n";
import { showToast } from "@/lib/toast";
import {
  blockMarkdown,
  turnIntoBlocks,
  type BlockRef,
  type TurnIntoId,
} from "../blockops";
import type { EditorHost } from "../host";
import { deleteCapturedBlocks } from "../selection";
import { insertPaste } from "../paste";
import { calloutElement } from "../elements/callout";
import {
  Code2, Heading1, Heading2, Heading3, Heading4, Heading5, Heading6,
  List, ListChecks, ListOrdered, Minus, Sigma, Table2, TextQuote, Type,
  type LucideIcon,
} from "lucide-react";

// The callout definition always declares turnInto (pinned by test).
const calloutTurnInto = calloutElement.turnInto!;

export const TURN_INTO: { id: TurnIntoId; zh: string; en: string; icon: LucideIcon }[] = [
  { id: "p", icon: Type, zh: "段落", en: "Paragraph" },
  { id: "h1", icon: Heading1, zh: "标题 1", en: "Heading 1" },
  { id: "h2", icon: Heading2, zh: "标题 2", en: "Heading 2" },
  { id: "h3", icon: Heading3, zh: "标题 3", en: "Heading 3" },
  { id: "h4", icon: Heading4, zh: "标题 4", en: "Heading 4" },
  { id: "h5", icon: Heading5, zh: "标题 5", en: "Heading 5" },
  { id: "h6", icon: Heading6, zh: "标题 6", en: "Heading 6" },
  { id: "ul", icon: List, zh: "无序列表", en: "Bulleted list" },
  { id: "ol", icon: ListOrdered, zh: "有序列表", en: "Numbered list" },
  { id: "todo", icon: ListChecks, zh: "待办", en: "To-do" },
  { id: "quote", icon: TextQuote, zh: "引用", en: "Quote" },
  { id: calloutTurnInto.id as TurnIntoId, icon: calloutTurnInto.icon, zh: calloutTurnInto.label.zh, en: calloutTurnInto.label.en },
  { id: "code", icon: Code2, zh: "代码块", en: "Code block" },
  { id: "math", icon: Sigma, zh: "公式", en: "Equation" },
  { id: "divider", icon: Minus, zh: "分割线", en: "Divider" },
  { id: "table", icon: Table2, zh: "表格", en: "Table" },
];

/**
 * Ref callback for link-edit inputs: select the prefilled URL once
 * on open so typing replaces it (AFFiNE/Notion edit behaviour; a
 * caret at the end appends instead). The dataset guard keeps
 * re-renders from re-selecting while the user types.
 */
export function selectOnceRef(el: HTMLInputElement | null): void {
  if (el && !el.dataset.micaSelected) {
    el.dataset.micaSelected = "1";
    el.select();
  }
}

/** Resolves true only when the text actually reached the clipboard. */
export async function copyText(text: string): Promise<boolean> {
  if (!navigator.clipboard?.writeText) {
    showToast(trCurrent("无法访问剪贴板，请用快捷键", "Clipboard unavailable; use the shortcut"), "error");
    return false;
  }
  try {
    await navigator.clipboard.writeText(text);
    showToast(trCurrent("已复制", "Copied"), "success");
    return true;
  } catch {
    showToast(trCurrent("无法访问剪贴板，请用快捷键", "Clipboard unavailable; use the shortcut"), "error");
    return false;
  }
}

/** Batch turn-into with a skipped-count toast (never silent). */
export function runTurnIntoBlocks({
  editor,
  blocks,
  id,
}: {
  editor: Editor;
  blocks: BlockRef[];
  id: TurnIntoId;
}): void {
  const result = turnIntoBlocks(editor, blocks, id);
  if (!result) {
    showToast(
      trCurrent("这些块无法转换为该类型", "These blocks cannot turn into that type"),
      "error",
    );
    return;
  }
  if (result.skipped > 0) {
    showToast(
      trCurrent(
        `已转换 ${result.converted} 个块，${result.skipped} 个无法转换已保留`,
        `Turned ${result.converted} blocks; ${result.skipped} could not convert and were kept`,
      ),
      "info",
    );
  }
}

/**
 * Block-range clipboard actions shared by the block menu, the
 * desktop selection toolbar and the mobile block bar, so every
 * surface copies/cuts the exact same payload. The payload is the
 * per-block Markdown joined by a blank line (a block-range
 * selection is not a text selection: textBetween drops atoms).
 */
export function copyBlocks(editor: Editor, blocks: BlockRef[]): void {
  void copyText(blocks.map((block) => blockMarkdown(editor, block)).join("\n\n"));
}

/**
 * Cut captured blocks: delete only after the copy is known to have
 * succeeded (a blocked clipboard would lose the content), and
 * delete the captured blocks — revalidated — not whatever selection
 * is active after the clipboard write resolves.
 */
export function cutBlocks(editor: Editor, blocks: BlockRef[]): void {
  const captured = [...blocks];
  const payload = captured
    .map((block) => blockMarkdown(editor, block))
    .join("\n\n");
  void (async () => {
    if (!(await copyText(payload))) return;
    if (!deleteCapturedBlocks(editor, captured)) {
      showToast(
        trCurrent("块已变化，未删除（已复制）", "Blocks changed; not deleted (copied)"),
        "error",
      );
    }
  })();
}

/** Paste at the block selection (block menu / toolbar wording). */
export function pasteBlock(editor: Editor, host: EditorHost): void {
  pasteFromClipboard({
    editor,
    host,
    messages: {
      readBlocked: [
        "无法读取剪贴板，请用 Cmd/Ctrl+V",
        "Clipboard read blocked; use Cmd/Ctrl+V",
      ],
      selectionMoved: ["光标已移动，粘贴已取消", "Cursor moved; paste cancelled"],
    },
  });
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
    showToast(trCurrent(...messages.readBlocked), "error");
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
        showToast(trCurrent(...messages.selectionMoved), "error");
        return;
      }
      insertPaste(editor, text, undefined, { fromMenu: true });
    })
    .catch(() => showToast(trCurrent(...messages.readBlocked), "error"));
}
