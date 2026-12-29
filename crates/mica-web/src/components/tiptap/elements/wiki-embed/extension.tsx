import type { EditorHostRef } from "../../host";
import { IMAGE_EXT, splitWikiInner, joinWiki } from "../shared/wiki";
import { WikiEmbedView } from "./view";
import { Node, mergeAttributes } from "@tiptap/core";
import { ReactNodeViewRenderer } from "@tiptap/react";

/**
 * Split an image embed's alias parts into caption + size.
 *
 * Approved syntax (Obsidian-compatible): `![[img|400]]` is width,
 * `![[img|图注|400]]` is caption + width, `![[img|400x300]]` is
 * width×height. A lone numeric part is therefore always a width,
 * which left a purely numeric caption ("2024") inexpressible: it was
 * silently reinterpreted as a 2024px width. The explicit terminator
 * `![[img|2024|]]` (trailing empty part) now means "caption, no
 * size", and rendering a numeric caption without a size emits that
 * form, so the caption survives the round-trip as a caption.
 */
export function parseWikiEmbedAlias(aliasParts: string[]): {
  caption: string;
  width: number | null;
  height: number | null;
} {
  const parts = aliasParts.map((part) => part.trim());
  if (parts.length >= 2 && parts[parts.length - 1] === "") {
    return { caption: parts.slice(0, -1).join("|"), width: null, height: null };
  }
  const last = parts[parts.length - 1] ?? "";
  const size = /^(\d{2,4})(?:x(\d{2,4}))?$/.exec(last);
  if (size && parts.length >= 1 && last !== "") {
    return {
      caption: parts.slice(0, -1).join("|"),
      width: Number(size[1]),
      height: size[2] ? Number(size[2]) : null,
    };
  }
  return { caption: parts.join("|"), width: null, height: null };
}

/** Alias parts for an image embed, inverse of parseWikiEmbedAlias. */
export function wikiEmbedAliasParts(
  caption: string,
  width: number | null,
  height: number | null,
): string[] {
  const cleanCaption = caption.trim();
  const parts: string[] = [];
  if (cleanCaption) parts.push(cleanCaption);
  if (width) {
    parts.push(height ? `${width}x${height}` : String(width));
  } else if (/^\d+$/.test(cleanCaption)) {
    // Numeric caption with no size needs the explicit terminator,
    // otherwise the next parse reads it back as a width.
    parts.push("");
  }
  return parts;
}

export function makeWikiEmbed(hostRef: EditorHostRef) {
  return Node.create({
    name: "wikiEmbed",
    group: "inline",
    inline: true,
    atom: true,
    priority: 1100,
    addAttributes() {
      return {
        target: { default: "" },
        alias: { default: null },
        caption: { default: "" },
        width: { default: null },
        height: { default: null },
      };
    },
    parseHTML() {
      return [{ tag: '[data-type="wiki-embed"]' }];
    },
    renderHTML({ node, HTMLAttributes }) {
      const { target, caption, width, height } = node.attrs;
      if (IMAGE_EXT.test(String(target))) {
        return [
          "img",
          mergeAttributes(HTMLAttributes, {
            "data-type": "wiki-embed",
            src: target,
            alt: caption || target,
            ...(width ? { width } : {}),
            ...(height ? { height } : {}),
          }),
        ];
      }
      return [
        "span",
        mergeAttributes(HTMLAttributes, { "data-type": "wiki-embed", "data-target": target }),
        String(node.attrs.alias || target),
      ];
    },
    addNodeView() {
      return ReactNodeViewRenderer((props) => <WikiEmbedView {...props} hostRef={hostRef} />);
    },
    markdownTokenizer: {
      name: "wikiEmbed",
      level: "inline",
      start: (src: string) => src.indexOf("![["),
      tokenize(src: string) {
        const match = /^!\[\[([^\]\n]+)\]\]/.exec(src);
        if (!match) return undefined;
        const { target, aliasParts } = splitWikiInner(match[1]);
        if (!target || target.includes("#")) return undefined;
        let alias: string | null = null;
        let caption = "";
        let width: number | null = null;
        let height: number | null = null;
        if (IMAGE_EXT.test(target)) {
          ({ caption, width, height } = parseWikiEmbedAlias(aliasParts));
        } else {
          alias = aliasParts.length ? aliasParts.join("|") : null;
        }
        return { type: "wikiEmbed", raw: match[0], target, alias, caption, width, height };
      },
    },
    parseMarkdown(token: Record<string, unknown>) {
      return {
        type: "wikiEmbed",
        attrs: {
          target: token.target,
          alias: token.alias,
          caption: token.caption,
          width: token.width,
          height: token.height ?? null,
        },
      };
    },
    renderMarkdown(node) {
      const { target, alias, caption, width, height } = node.attrs ?? {};
      if (IMAGE_EXT.test(String(target ?? ""))) {
        const parts = wikiEmbedAliasParts(
          String(caption ?? ""),
          width ? Number(width) : null,
          height ? Number(height) : null,
        );
        return `![[${joinWiki({ target: String(target), aliasParts: parts })}]]`;
      }
      return `![[${joinWiki({ target: String(target ?? ""), aliasParts: alias ? [String(alias)] : [] })}]]`;
    },
  });
}
