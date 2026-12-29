// Markdown image UI: caption/replace/download tools, width resize handles.
import { useTapTracker } from "../../tapmodel";
import { useReadOnlyTick } from "../../readOnlyGuard";
import type { EditorHostRef } from "../../host";
import { ImageTools, CaptionInput, EmbedResizeHandles } from "../shared/ui";
import { NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react";
import { useState } from "react";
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

export function makeMicaImageView(hostRef: EditorHostRef) {
  return (props: ReactNodeViewProps) => <MdImageView {...props} hostRef={hostRef} />;
}
