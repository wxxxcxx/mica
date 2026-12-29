// Link card schema/parser: a bare external URL block rendered as a card.
import type { EditorHostRef } from "../../host";
import { Node, mergeAttributes } from "@tiptap/core";
import { ReactNodeViewRenderer } from "@tiptap/react";
import { makeLinkCardView } from "./ui";
export function makeLinkCard(hostRef: EditorHostRef) {
  return Node.create({
    name: "linkCard",
    group: "block",
    atom: true,
    priority: 900,
    addAttributes() {
      return { url: { default: "" }, title: { default: "" }, bare: { default: false } };
    },
    parseHTML() { return [{ tag: 'div[data-type="link-card"]' }]; },
    renderHTML({ node, HTMLAttributes }) {
      return ["div", mergeAttributes(HTMLAttributes, { "data-type": "link-card" }),
        String(node.attrs.title || node.attrs.url)];
    },
    addNodeView() {
      return ReactNodeViewRenderer(makeLinkCardView(hostRef));
    },
    markdownTokenizer: {
      name: "linkCard",
      level: "block",
      start: (src: string) => src.search(/^(?:\[[^\]\n]+\]\(https?:\/\/|https?:\/\/)/m),
      tokenize(src: string) {
        const link = /^\[([^\]\n*_`]+)\]\((https?:\/\/[^)\s]+)\)[ \t]*(?:\n|$)/.exec(src);
        if (link) {
          return { type: "linkCard", raw: link[0].replace(/\n$/, ""), title: link[1].trim(), url: link[2], bare: false };
        }
        const bare = /^(https?:\/\/[^\s]+)[ \t]*(?:\n|$)/.exec(src);
        if (bare) {
          return { type: "linkCard", raw: bare[0].replace(/\n$/, ""), title: "", url: bare[1], bare: true };
        }
        return undefined;
      },
    },
    parseMarkdown(token: Record<string, unknown>) {
      return { type: "linkCard", attrs: { url: token.url, title: token.title, bare: token.bare } };
    },
    renderMarkdown(node) {
      const { url, title, bare } = node.attrs ?? {};
      return bare || !title ? String(url ?? "") : `[${title}](${url})`;
    },
  });
}
