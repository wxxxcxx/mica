// Block math: official BlockMath with Mica's `$$…$$` input rule and
// two-stage NodeView.
import type { EditorHostRef } from "../../host";
import { InputRule } from "@tiptap/core";
import { BlockMath } from "@tiptap/extension-mathematics";
import { ReactNodeViewRenderer } from "@tiptap/react";
import { makeMathView } from "../shared/mathView";

export function makeBlockMath(hostRef: EditorHostRef) {
  return BlockMath.extend({
    // Mica convention: $$…$$ block (stock input rule is $$$…$$$).
    addInputRules() {
      return [
        new InputRule({
          find: /^\$\$([^$]+)\$\$$/,
          handler: ({ state, range, match }) => {
            const latex = match[1].trim();
            const $from = state.doc.resolve(range.from);
            const node = this.type.create({ latex });
            const replacement =
              $from.depth > 0 &&
              $from.parent.isTextblock &&
              range.from === $from.start() &&
              range.to === $from.end() &&
              $from.node(-1).canReplaceWith($from.index(-1), $from.indexAfter(-1), this.type)
                ? { from: $from.before(), to: $from.after() }
                : range;
            state.tr.replaceWith(replacement.from, replacement.to, node);
          },
        }),
      ];
    },
    addNodeView() {
      return ReactNodeViewRenderer(makeMathView(true, hostRef));
    },
  });
}
