// Helpers shared by the editor menu subsystems (block menu,
// selection bubble, slash menu, mobile toolbar, link hover).
// Turn-into entries live in the element registry (../registry).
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
