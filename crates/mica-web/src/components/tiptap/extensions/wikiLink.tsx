import type { EditorHostRef } from "../host";
import { splitWikiInner, joinWiki } from "./shared";
import { Node, mergeAttributes } from "@tiptap/core";
import { cn } from "@/lib/utils";
import { wikilinkClass, wikilinkUnresolvedClass } from "@/lib/homeEditorClasses";
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react";

// ---------------------------------------------------------------- WikiLink
function WikiLinkView({ node, hostRef }: ReactNodeViewProps & { hostRef: EditorHostRef }) {
  const host = hostRef.current;
  const target = String(node.attrs.target ?? "");
  const label = String(node.attrs.alias || target);
  const unresolved = !host.vault.isWikiResolved(target);
  return (
    <NodeViewWrapper as="span" className="mica-wikilink-wrap">
      <button
        type="button"
        className={cn(wikilinkClass, unresolved && wikilinkUnresolvedClass)}
        title={unresolved || label !== target ? target : undefined}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => host.ui.openWiki(target, false)}
      >
        {label}
      </button>
    </NodeViewWrapper>
  );
}

export function makeWikiLink(hostRef: EditorHostRef) {
  return Node.create({
    name: "wikiLink",
    group: "inline",
    inline: true,
    atom: true,
    priority: 1050,
    addAttributes() {
      return { target: { default: "" }, heading: { default: null }, alias: { default: null } };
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
      return ReactNodeViewRenderer((props) => <WikiLinkView {...props} hostRef={hostRef} />);
    },
    markdownTokenizer: {
      name: "wikiLink",
      level: "inline",
      start: (src: string) => src.indexOf("[["),
      tokenize(src: string) {
        const match = /^\[\[([^\]\n]+)\]\]/.exec(src);
        if (!match) return undefined;
        const { target, heading, aliasParts } = splitWikiInner(match[1]);
        if (!target) return undefined;
        return {
          type: "wikiLink",
          raw: match[0],
          target,
          heading,
          alias: aliasParts.length ? aliasParts.join("|") : null,
        };
      },
    },
    parseMarkdown(token: Record<string, unknown>) {
      return {
        type: "wikiLink",
        attrs: { target: token.target as string, heading: token.heading as string | null, alias: token.alias as string | null },
      };
    },
    renderMarkdown(node) {
      const { target, heading, alias } = node.attrs ?? {};
      return `[[${joinWiki({ target: String(target ?? ""), heading: (heading as string) ?? null, aliasParts: alias ? [String(alias)] : [] })}]]`;
    },
  });
}
