import { useTapTracker } from "../tapmodel";
import { useReadOnlyTick } from "./readOnlyGuard";
import type { EditorHostRef } from "../host";
import { ImageTools, CaptionInput, EmbedResizeHandles } from "./imageTools";
import { Image } from "@tiptap/extension-image";
import { Link } from "@tiptap/extension-link";
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react";
import { useState } from "react";

// ------------------------------------------------------- link / image fixes
function angleDest(dest: string): string {
  return /[\s()]/.test(dest) ? `<${dest.replace(/>/g, "%3E")}>` : dest;
}

export const MicaLink = Link.extend({
  renderMarkdown(node, helpers) {
    const href = angleDest(String(node.attrs?.href ?? ""));
    const title = String(node.attrs?.title ?? "").replace(/["\\]/g, "\\$&");
    const text = helpers.renderChildren(node);
    return title ? `[${text}](${href} "${title}")` : `[${text}](${href})`;
  },
});

function MdImageView({
  node,
  selected,
  updateAttributes,
  hostRef,
  editor,
  getPos,
}: ReactNodeViewProps & { hostRef: EditorHostRef }) {
  useReadOnlyTick(editor);
  const host = hostRef.current;
  const src = String(node.attrs.src ?? "");
  const alt = String(node.attrs.alt ?? "");
  const width = node.attrs.width ? Number(node.attrs.width) : null;
  const [editingCaption, setEditingCaption] = useState(false);
  const tap = useTapTracker(editor, getPos);
  return (
    <NodeViewWrapper
      as="span"
      className="mica-embed-image"
      data-selected={selected || undefined}
      onPointerDown={tap.onPointerDown}
      onMouseDown={tap.onMouseDown}
      onClick={(event: React.MouseEvent<HTMLElement>) => {
        if (host.session.readOnly) return;
        if ((event.target as HTMLElement).closest(".mica-image-tools, .mica-resize-handle, input")) return;
        const decision = tap.decision("image");
        if (decision === "select") tap.select();
        else if (decision === "edit") setEditingCaption(true);
      }}
    >
      <span className="mica-embed-frame" style={width ? { width: `${width}px` } : undefined}>
        <img src={host.vault.resolveAssetUrl(src)} alt={alt} draggable={false} />
        <EmbedResizeHandles width={width} onResize={(next) => updateAttributes({ width: next })} />
        <ImageTools
          host={host}
          editor={editor}
          src={src}
          onCaption={() => setEditingCaption(true)}
          onReplace={(path) => updateAttributes({ src: path })}
        />
      </span>
      {editingCaption ? (
        <CaptionInput
          host={host}
          value={alt}
          onSave={(next) => { updateAttributes({ alt: next }); setEditingCaption(false); }}
          onCancel={() => setEditingCaption(false)}
        />
      ) : (
        alt && <span className="mica-embed-caption">{alt}</span>
      )}
    </NodeViewWrapper>
  );
}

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
      return ReactNodeViewRenderer((props) => <MdImageView {...props} hostRef={hostRef} />);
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
