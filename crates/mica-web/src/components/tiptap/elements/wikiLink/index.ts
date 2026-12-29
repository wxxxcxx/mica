// Wikilink element: hand-written atom node (no official Tiptap
// extension parses `[[target|alias]]`; schema in
// extensions/wikiLink, assembled by build.ts). Plain click edits
// in the picker popover, Mod/middle click and reading click open.
import { ExternalLink } from "lucide-react";
import { editAction, type ElementDefinition } from "../definition";
import { WikiLinkEditor } from "./editor";
import { wikiLinkAttrsAt } from "./model";

export const wikiLinkElement: ElementDefinition = {
  type: "wikiLink",
  label: { zh: "双链", en: "Wiki link" },
  click: "edit-first",
  editor: WikiLinkEditor,
  at: (state, pos) => {
    const node = state.doc.nodeAt(pos);
    return node?.type.name === "wikiLink"
      ? { from: pos, to: pos + node.nodeSize }
      : null;
  },
  actions: (ctx) => {
    if (!wikiLinkAttrsAt(ctx.editor.state, ctx.range)) return [];
    return [
      {
        id: "open",
        label: { zh: "打开", en: "Open" },
        icon: ExternalLink,
        run: (actionCtx) => {
          const attrs = wikiLinkAttrsAt(actionCtx.editor.state, actionCtx.range);
          // Missing targets go through host.openWiki, whose
          // create-note prompt is the retained behaviour.
          if (attrs) actionCtx.host.ui.openWiki(attrs.target, false);
        },
      },
      editAction("wikiLink", (actionCtx) =>
        Boolean(wikiLinkAttrsAt(actionCtx.editor.state, actionCtx.range)),
      ),
    ];
  },
};
