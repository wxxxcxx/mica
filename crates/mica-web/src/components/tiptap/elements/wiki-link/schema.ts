// Wikilink schema/parser: the hand-written inline atom node.
import type { EditorHostRef } from "../../host";
import { splitWikiInner, joinWiki } from "../shared/model";
import { Node, mergeAttributes } from "@tiptap/core";
import { ReactNodeViewRenderer } from "@tiptap/react";
import {
  decideElementClick,
  type ElementClickContext,
  type ElementClickEvent,
} from "../../element-framework/click";
import { makeWikiLinkView } from "./ui";

// Official Tiptap has no wikilink extension, so the atom node is
// hand-written; its display and behaviour are Mica's own, declared
// in the element definition (click "edit-first", editor popover).
// Clicking a note link while writing never navigates away; opening is
// explicit: Mod-click, middle click, the popover's Open button, or a
// plain click in reading mode. Touch is two-stage.
export type WikiLinkClickEvent = ElementClickEvent;
export type WikiLinkClickContext = ElementClickContext;

/** Whether this click on a wikilink opens the note instead of
 *  editing it / selecting the atom. Thin wrapper over the shared
 *  edit-first executor. */
export function wikiLinkClickOpens(
  event: WikiLinkClickEvent,
  context: WikiLinkClickContext,
): boolean {
  return decideElementClick("edit-first", event, context) === "activate";
}

export function makeWikiLink(hostRef: EditorHostRef) {
  return Node.create({
    name: "wikiLink",
    group: "inline",
    inline: true,
    atom: true,
    priority: 1050,
    addAttributes() {
      return { target: { default: "" }, alias: { default: null } };
    },
    parseHTML() {
      return [{ tag: 'a[data-type="wiki-link"]' }];
    },
    renderHTML({ node, HTMLAttributes }) {
      return [
        "a",
        mergeAttributes(HTMLAttributes, {
          "data-type": "wiki-link",
          "data-target": node.attrs.target,
          href: "#",
        }),
        String(node.attrs.alias || node.attrs.target),
      ];
    },
    addNodeView() {
      return ReactNodeViewRenderer(makeWikiLinkView(hostRef));
    },
    markdownTokenizer: {
      name: "wikiLink",
      level: "inline",
      start: (src: string) => src.indexOf("[["),
      tokenize(src: string) {
        const match = /^\[\[([^\]\n]+)\]\]/.exec(src);
        if (!match) return undefined;
        const { target, aliasParts } = splitWikiInner(match[1]);
        if (!target || target.includes("#")) return undefined;
        return {
          type: "wikiLink",
          raw: match[0],
          target,
          alias: aliasParts.length ? aliasParts.join("|") : null,
        };
      },
    },
    parseMarkdown(token: Record<string, unknown>) {
      return {
        type: "wikiLink",
        attrs: { target: token.target as string, alias: token.alias as string | null },
      };
    },
    renderMarkdown(node) {
      const { target, alias } = node.attrs ?? {};
      return `[[${joinWiki({ target: String(target ?? ""), aliasParts: alias ? [String(alias)] : [] })}]]`;
    },
  });
}
