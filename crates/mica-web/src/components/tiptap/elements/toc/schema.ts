// TOC schema/parser: the tocBlock node.
import type { EditorHostRef } from "../../host";
import { Node, mergeAttributes } from "@tiptap/core";
import { ReactNodeViewRenderer } from "@tiptap/react";
import { makeTocView } from "./ui";
export function makeToc(hostRef: EditorHostRef) {
  return Node.create({
    name: "tocBlock",
    group: "block",
    atom: true,
    priority: 950,
    parseHTML() { return [{ tag: 'div[data-type="toc"]' }]; },
    renderHTML({ HTMLAttributes }) {
      return ["div", mergeAttributes(HTMLAttributes, { "data-type": "toc" }), "[[toc]]"];
    },
    addNodeView() {
      return ReactNodeViewRenderer(makeTocView(hostRef));
    },
    markdownTokenizer: {
      name: "tocBlock",
      level: "block",
      start: (src: string) => src.search(/^\[\[toc\]\][ \t]*$/m),
      tokenize(src: string) {
        const match = /^\[\[toc\]\][ \t]*(?:\n|$)/.exec(src);
        if (!match) return undefined;
        return { type: "tocBlock", raw: match[0].replace(/\n$/, "") };
      },
    },
    parseMarkdown() { return { type: "tocBlock" }; },
    renderMarkdown() { return "[[toc]]"; },
  });
}
