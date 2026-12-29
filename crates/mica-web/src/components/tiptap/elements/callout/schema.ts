// Callout schema and Markdown tokenizer: Mica's own callout node
// (`> [!TYPE] title`), rendered through the UI view factory.
import type { EditorHostRef } from "../../host";
import { joinCalloutEmoji, splitCalloutEmoji } from "../../missing";
import { Node, mergeAttributes } from "@tiptap/core";
import { ReactNodeViewRenderer } from "@tiptap/react";
import { makeCalloutView } from "./ui";

export function makeCallout(hostRef: EditorHostRef) {
  return Node.create({
    name: "callout",
    group: "block",
    content: "block+",
    defining: true,
    priority: 1000,
    addAttributes() {
      return {
        kind: { default: "NOTE" },
        title: { default: "" },
        inlineBody: { default: false },
        emoji: { default: "" },
      };
    },
    parseHTML() {
      return [{ tag: 'div[data-type="callout"]' }];
    },
    renderHTML({ node, HTMLAttributes }) {
      return [
        "div",
        mergeAttributes(HTMLAttributes, {
          "data-type": "callout",
          "data-kind": String(node.attrs.kind).toLowerCase(),
        }),
        0,
      ];
    },
    addNodeView() {
      return ReactNodeViewRenderer(makeCalloutView(hostRef));
    },
    markdownTokenizer: {
      name: "callout",
      level: "block",
      start: (src: string) => src.search(/^>[ \t]?\[![A-Za-z][\w-]*\]/m),
      tokenize(src, _tokens, lexer) {
        const match = /^>[ \t]?\[!([A-Za-z][\w-]*)\][ \t]*([^\n]*)(?:\n((?:>[^\n]*(?:\n|$))*))?/.exec(src);
        if (!match) return undefined;
        const kind = match[1];
        const { emoji, rest } = splitCalloutEmoji(match[2].trim());
        const bodyRaw = (match[3] ?? "")
          .split("\n")
          .map((line) => line.replace(/^>[ \t]?/, ""))
          .join("\n")
          .replace(/\n+$/, "");
        const hasBody = bodyRaw.trim().length > 0;
        const title = hasBody ? rest : "";
        const body = hasBody ? bodyRaw : rest;
        const inlineBody = !hasBody && rest.length > 0;
        return {
          type: "callout",
          raw: match[0].replace(/\n$/, ""),
          kind,
          title,
          emoji,
          inlineBody,
          tokens: body ? lexer.blockTokens(`${body}\n`) : [],
        };
      },
    },
    parseMarkdown(token, helpers) {
      const content = helpers.parseChildren(token.tokens ?? []);
      return {
        type: "callout",
        attrs: { kind: token.kind, title: token.title, emoji: token.emoji ?? "", inlineBody: token.inlineBody },
        content: content.length ? content : [{ type: "paragraph" }],
      };
    },
    renderMarkdown(node, helpers) {
      const { kind, title, inlineBody, emoji } = node.attrs ?? {};
      const body = helpers.renderChildren(node.content ?? [], "\n\n").replace(/\n+$/, "");
      const singleLine =
        inlineBody &&
        !title &&
        (node.content ?? []).length === 1 &&
        node.content?.[0].type === "paragraph" &&
        !body.includes("\n");
      if (singleLine) {
        const head = joinCalloutEmoji(String(emoji ?? ""), body);
        return `> [!${kind}]${head ? ` ${head}` : ""}`;
      }
      const head = joinCalloutEmoji(String(emoji ?? ""), String(title ?? ""));
      const header = `> [!${kind}]${head ? ` ${head}` : ""}`;
      if (!body) return header;
      const quoted = body
        .split("\n")
        .map((line) => (line ? `> ${line}` : ">"))
        .join("\n");
      return `${header}\n${quoted}`;
    },
  });
}
