// Inline math: official InlineMath with Mica's `$…$` input rule and
// sharp inline NodeView.
import type { EditorHostRef } from "../../host";
import { InputRule } from "@tiptap/core";
import { InlineMath } from "@tiptap/extension-mathematics";
import { ReactNodeViewRenderer } from "@tiptap/react";
import { makeMathView } from "../shared/mathView";

/**
 * Inline-math input rule. The opening `$` may be glued to Chinese
 * text or CJK punctuation (`中文$x^2$`, `（$x$）`) exactly like the
 * completion triggers; ASCII word characters still block it so
 * `a$b$c` and prices stay literal.
 */
export const INLINE_MATH_INPUT_RE =
  /(?:^|[\s\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af，。、；：？！·…—「」『』《》〈〉“”‘’（）])\$([^\s$](?:[^$\n]*[^\s$])?)\$$/;

/**
 * A bare amount between dollar signs is a price, not a formula:
 * `价格$5和$10` must not turn `5和` into math when the second `$`
 * is typed. Formulas containing CJK need a TeX command (`\text{}`).
 */
export function isInlineMathLatex(latex: string): boolean {
  if (/^\d+(?:[.,]\d+)?$/.test(latex)) return false;
  if (/[\u3400-\u9fff\uf900-\ufaff]/.test(latex) && !latex.includes("\\")) return false;
  return true;
}

export function makeInlineMath(hostRef: EditorHostRef) {
  return InlineMath.extend({
    markdownTokenizer: {
      name: "inlineMath",
      level: "inline",
      start: (src: string) => src.indexOf("$"),
      tokenize(src: string) {
        const match = /^\$([^\s$](?:[^$\n]*[^\s$])?)\$(?!\$)/.exec(src);
        if (!match) return undefined;
        return { type: "inlineMath", raw: match[0], latex: match[1].trim() };
      },
    },
    // Mica convention: $…$ inline (stock input rule is $$…$$, Notion-style).
    addInputRules() {
      return [
        new InputRule({
          find: INLINE_MATH_INPUT_RE,
          handler: ({ state, range, match }) => {
            const latex = match[1];
            if (!isInlineMathLatex(latex)) return;
            const from = range.to - latex.length - 2;
            state.tr.replaceWith(from, range.to, this.type.create({ latex }));
          },
        }),
      ];
    },
    addNodeView() {
      return ReactNodeViewRenderer(makeMathView(false, hostRef));
    },
  });
}
