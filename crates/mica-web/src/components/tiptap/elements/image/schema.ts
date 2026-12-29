// Markdown image schema/parser: official Image plus the Mica width
// syntax `![alt](src =400x)`; rendered through the UI view factory.
import type { EditorHostRef } from "../../host";
import { angleDest } from "../shared/model";
import { Image } from "@tiptap/extension-image";
import { ReactNodeViewRenderer } from "@tiptap/react";
import { makeMicaImageView } from "./ui";
export function makeMicaImage(hostRef: EditorHostRef) {
  return Image.extend({
    addAttributes() {
      return {
        ...this.parent?.(),
        // Markdown width convention `![alt](src =400x)` (doc §10).
        width: {
          default: null,
          parseHTML: (element: HTMLElement) => {
            const value = element.getAttribute("width");
            return value ? Number(value) : null;
          },
          renderHTML: (attributes: Record<string, unknown>) =>
            attributes.width ? { width: attributes.width } : {},
        },
      };
    },
    addNodeView() {
      return ReactNodeViewRenderer(makeMicaImageView(hostRef));
    },
    markdownTokenizer: {
      name: "image",
      level: "inline",
      start: (src: string) => src.indexOf("!["),
      tokenize(src: string) {
        const match =
          /^!\[([^\]]*)\]\((<[^>]+>|[^\s)]+)\s+=(\d{2,4})x(?:\s+"([^"]*)")?\)/.exec(src);
        if (!match) return undefined;
        return {
          type: "image",
          raw: match[0],
          text: match[1],
          href: match[2].replace(/^<|>$/g, ""),
          width: Number(match[3]),
          title: match[4] ?? null,
        };
      },
    },
    parseMarkdown(token, helpers) {
      const t = token as unknown as Record<string, unknown>;
      return helpers.createNode("image", {
        src: t.href as string,
        title: (t.title as string | null) ?? null,
        alt: (t.text as string) ?? "",
        width: (t.width as number | null) ?? null,
      });
    },
    renderMarkdown(node) {
      const src = angleDest(String(node.attrs?.src ?? ""));
      // Alt is free text from the caption input: an unescaped ] or \
      // would break out of the ![...] and corrupt the destination.
      const alt = String(node.attrs?.alt ?? "")
        .replace(/\\/g, "\\\\")
        .replace(/([\[\]])/g, "\\$1")
        .replace(/\n/g, " ");
      const title = String(node.attrs?.title ?? "").replace(/["\\]/g, "\\$&");
      const width = node.attrs?.width ? ` =${Number(node.attrs.width)}x` : "";
      return title ? `![${alt}](${src}${width} "${title}")` : `![${alt}](${src}${width})`;
    },
  });
}
