// #tag element: decorated text, not a node (no official Tiptap
// inline-tag extension; decoration in ./extension,
// assembled by build.ts). Plain click edits in the popover,
// Mod/middle click and reading click open the tag search.
import { Hash } from "lucide-react";
import { tagRangeAtSelection } from "./schema";
import { editAction, type ElementDefinition } from "../../element-framework/definition";
import { catalogueSlash, slashChain } from "../../element-framework/helpers";
import { TagEditor } from "./ui";
import { tagAtRange } from "./model";

export const tagElement: ElementDefinition = {
  type: "tag",
  label: { zh: "标签", en: "Tag" },
  icon: Hash,
  click: "edit-first",
  editor: TagEditor,
  at: (state, pos) => {
    const found = tagRangeAtSelection(state.doc, pos + 1, pos + 1);
    return found && found.from === pos ? { from: found.from, to: found.to } : null;
  },
  actions: (ctx) => {
    if (!ctx.range || !tagAtRange(ctx.editor.state, ctx.range)) return [];
    return [
      {
        id: "open",
        label: { zh: "跳转搜索", en: "Open search" },
        icon: Hash,
        group: "primary",
        order: { inline: 10 },
        run: (actionCtx) => {
          const tag = actionCtx.range
            ? tagAtRange(actionCtx.editor.state, actionCtx.range)
            : null;
          if (tag) actionCtx.host.ui.openTag(tag);
        },
      },
      editAction("tag", (actionCtx) =>
        Boolean(
          actionCtx.range && tagAtRange(actionCtx.editor.state, actionCtx.range),
        ),
      ),
    ];
  },
  slash: [
    catalogueSlash({
      id: "tag", group: "insert",
      label: { zh: "标签", en: "Tag" },
      desc: { zh: "给笔记打标签", en: "Tag this note" },
      md: "#", kwZh: "标签", kwEn: "tag label",
      order: 17,
      insert: (ctx) => { slashChain(ctx).insertContent("#").run(); },
    }),
  ],
};
