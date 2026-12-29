import { SquareChevronDown } from "lucide-react";
import { currentBlock } from "../../blockops";
import { extraSlash, slashChain } from "../../element-framework/helpers";
import type { ElementDefinition } from "../../element-framework/definition";

// Toggle is not a node: a heading whose fold state is view-only
// (the file keeps a plain heading + blocks). It exists only as
// a slash entry.
export const toggleHeadingElement: ElementDefinition = {
  type: "toggleHeading",
  label: { zh: "Toggle 折叠标题", en: "Toggle heading" },
  icon: SquareChevronDown,
  click: "activate",
  slash: [
    extraSlash({
      id: "toggle", group: "extended",
      label: { zh: "Toggle 折叠标题", en: "Toggle heading" },
      order: 2,
      matchWords: ["toggle", "折叠"],
      insert: (ctx) => {
        const { editor } = ctx;
        // Guarantee at least one child block so the fold triangle
        // exists immediately, then put the cursor back on the
        // title. The heading starts empty: a prefilled title
        // landed in the file whenever the user clicked away.
        slashChain(ctx).setHeading({ level: 2 }).run();
        const heading = currentBlock(editor);
        if (heading) {
          const after = heading.pos + heading.node.nodeSize;
          const next = editor.state.doc.nodeAt(after);
          const nextIsPeerHeading =
            next?.type.name === "heading" && Number(next.attrs.level ?? 1) <= 2;
          if (!next || nextIsPeerHeading) {
            editor.view.dispatch(
              editor.state.tr.insert(after, editor.schema.nodes.paragraph.create()),
            );
          }
          editor.chain().focus().setTextSelection(heading.pos + 1).run();
        }
      },
    }),
  ],
};
