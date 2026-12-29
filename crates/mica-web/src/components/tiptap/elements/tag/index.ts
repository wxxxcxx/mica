// #tag element: decorated text, not a node (no official Tiptap
// inline-tag extension; decoration in extensions/tagDecoration,
// assembled by build.ts). Plain click edits in the popover,
// Mod/middle click and reading click open the tag search.
import { Hash } from "lucide-react";
import { tagRangeAtSelection } from "../../extensions/tagDecoration";
import { editAction, type ElementDefinition } from "../definition";
import { TagEditor } from "./editor";
import { tagAtRange } from "./model";

export const tagElement: ElementDefinition = {
  type: "tag",
  label: { zh: "标签", en: "Tag" },
  click: "edit-first",
  editor: TagEditor,
  at: (state, pos) => {
    const found = tagRangeAtSelection(state.doc, pos + 1, pos + 1);
    return found && found.from === pos ? { from: found.from, to: found.to } : null;
  },
  actions: (ctx) => {
    if (!tagAtRange(ctx.editor.state, ctx.range)) return [];
    return [
      {
        id: "open",
        label: { zh: "跳转搜索", en: "Open search" },
        icon: Hash,
        run: (actionCtx) => {
          const tag = tagAtRange(actionCtx.editor.state, actionCtx.range);
          if (tag) actionCtx.host.ui.openTag(tag);
        },
      },
      editAction("tag", (actionCtx) =>
        Boolean(tagAtRange(actionCtx.editor.state, actionCtx.range)),
      ),
    ];
  },
};
