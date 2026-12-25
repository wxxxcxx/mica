// Block-selection keyboard layer (replication doc §3): Escape / Shift+Arrow
// multi-block selection, block-scoped Mod-a, Mod-d duplicate, Mod-Shift+Arrow
// moves, Mod-k link editor, Delete/Backspace on selected blocks.
import { Extension, type Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import {
  blockAt,
  currentBlock,
  deleteBlock,
  duplicateBlock,
  moveBlock,
  selectBlock,
} from "./blockops";
import { multiPluginKey, multiSpan, topLevelBlocks } from "./missing";

/** Block-selection keyboard layer (replication doc §3). */
export const BlockKeys = Extension.create({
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
