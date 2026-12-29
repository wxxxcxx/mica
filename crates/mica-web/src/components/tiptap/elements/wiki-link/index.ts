// Wikilink element: hand-written atom node (no official Tiptap
// extension parses `[[target|alias]]`; schema in
// ./schema, assembled by build.ts). Plain click edits
// in the picker popover (target + display name), Mod/middle
// click and reading click open.
import { Braces, ExternalLink } from "lucide-react";
import { editAction, type ElementDefinition } from "../../element-framework/definition";
import { catalogueSlash, slashChain } from "../../element-framework/helpers";
import { WikiLinkEditor } from "./ui";
import { wikiLinkAttrsAt } from "./model";

export const wikiLinkElement: ElementDefinition = {
  type: "wikiLink",
  label: { zh: "双链", en: "Wiki link" },
  icon: Braces,
  click: "edit-first",
  editor: WikiLinkEditor,
  at: (state, pos) => {
    const node = state.doc.nodeAt(pos);
    return node?.type.name === "wikiLink"
      ? { from: pos, to: pos + node.nodeSize }
      : null;
  },
  actions: (ctx) => {
    if (!ctx.range || !wikiLinkAttrsAt(ctx.editor.state, ctx.range)) return [];
    return [
      {
        id: "open",
        label: { zh: "打开", en: "Open" },
        icon: ExternalLink,
        group: "primary",
        order: { inline: 10 },
        run: (actionCtx) => {
          const attrs = actionCtx.range
            ? wikiLinkAttrsAt(actionCtx.editor.state, actionCtx.range)
            : null;
          // Missing targets go through host.openWiki, whose
          // create-note prompt is the retained behaviour.
          if (attrs) actionCtx.host.ui.openWiki(attrs.target, false);
        },
      },
      editAction("wikiLink", (actionCtx) =>
        Boolean(
          actionCtx.range &&
            wikiLinkAttrsAt(actionCtx.editor.state, actionCtx.range),
        ),
      ),
    ];
  },
  slash: [
    catalogueSlash({
      id: "wikilink", group: "insert",
      label: { zh: "双链", en: "Wiki link" },
      desc: { zh: "链接到已有笔记", en: "Link to an existing note" },
      md: "[[]]", kwZh: "双链 链接 笔记", kwEn: "wikilink link note",
      order: 15,
      insert: (ctx) => { slashChain(ctx).insertContent("[[").run(); },
    }),
  ],
};
