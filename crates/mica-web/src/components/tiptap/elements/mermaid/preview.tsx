// Mermaid support for code blocks: rendered preview component plus the
// guard plugin that keeps the caret out of preview blocks and routes
// keyboard entry back to the source view.
import { useEffect, useRef, useState } from "react";
import type { Node as PMNode } from "@tiptap/pm/model";
import { tr } from "@/lib/i18n";
import { useThemePreference, useTranslation } from "@/app/preferences";
import { errorMessage } from "@/lib/errorMessage";

let mermaidCounter = 0;

// Code blocks currently showing the Mermaid preview. Their source is
// not mounted as editable content, and the guard plugin below keeps
// the text cursor out of them entirely (no blind typing into hidden
// source). Keyed by node identity: unchanged nodes keep identity
// across transactions, and the NodeView re-registers on change.
const previewMermaidNodes = new Set<PMNode>();

/** Whether a codeBlock node is currently showing the Mermaid preview. */
export function isMermaidPreviewNode(node: PMNode): boolean {
  return previewMermaidNodes.has(node);
}

/** Unregister a preview node before placing the caret in its source. */
export function unregisterMermaidPreview(node: PMNode) {
  previewMermaidNodes.delete(node);
}

// The NodeView's enterSource for each preview block, so keyboard
// entry (Enter on the NodeSelection, ./keymap) takes the exact same
// path as the second tap / eye button: unregister from the guard,
// flip preview off, caret at the end of the source. Moving the caret
// inside without this would leave the preview mounted (hidden,
// inert source) and the guard would bounce the selection straight
// back to a NodeSelection.
const previewMermaidEnterSource = new Map<PMNode, () => void>();

/** Register a preview block and its enter-source action; returns the
 *  cleanup that unregisters both. */
export function registerMermaidPreview(
  node: PMNode,
  enterSource: () => void,
): () => void {
  previewMermaidNodes.add(node);
  previewMermaidEnterSource.set(node, enterSource);
  return () => {
    previewMermaidNodes.delete(node);
    if (previewMermaidEnterSource.get(node) === enterSource) {
      previewMermaidEnterSource.delete(node);
    }
  };
}

/** Explicitly enter the source of a preview block. False when the
 *  node is not a mounted Mermaid preview (source mode, plain code),
 *  so the caller falls back to the ordinary textblock behaviour. */
export function enterMermaidPreviewSource(node: PMNode): boolean {
  const enterSource = previewMermaidEnterSource.get(node);
  if (!enterSource) return false;
  enterSource();
  return true;
}

export function MermaidBlock({
  block,
  code,
  minHeight,
  onDoubleClick,
  onMeasuredHeight,
}: {
  block: string;
  code: string;
  /** Reserved height so preview/source toggling does not jump. */
  minHeight: number;
  onDoubleClick: () => void;
  onMeasuredHeight: (height: number) => void;
}) {
  const { lang } = useTranslation();
  const [svg, setSvg] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const { resolvedTheme: theme } = useThemePreference();
  const previewHostRef = useRef<HTMLDivElement>(null);

  // Theme flips re-render via useThemePreference (SVG bakes palette).
  // Report the rendered height so the source view can reserve the
  // same space (size stability across the preview/source toggle).
  useEffect(() => {
    const previewHost = previewHostRef.current;
    if (!previewHost || loading) return;
    onMeasuredHeight(previewHost.getBoundingClientRect().height);
  }, [svg, error, loading, onMeasuredHeight]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    if (!code.trim()) {
      setSvg("");
      setError(tr(lang, "Mermaid 源码为空", "Mermaid source is empty"));
      setLoading(false);
      return;
    }
    void (async () => {
      try {
        const mod = await import("mermaid");
        const mermaid = mod.default;
        const dark = theme === "dark";
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: dark ? "dark" : "default",
        });
        const rendered = await mermaid.render(
          `mica-mermaid-${++mermaidCounter}`,
          code,
        );
        if (!cancelled) {
          setSvg(rendered.svg);
          setLoading(false);
        }
      } catch (err) {
        if (!cancelled) {
          setSvg("");
          setError(errorMessage(err, String(err)));
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [code, lang, theme]);

  if (error) {
    return (
      <div
        ref={previewHostRef}
        className="mermaid-block error"
        style={{ minHeight }}
        onDoubleClick={onDoubleClick}
      >
        <pre className="mermaid-source">{block}</pre>
        <p className="mermaid-error">{error}</p>
      </div>
    );
  }
  if (loading || !svg) {
    return (
      <div
        ref={previewHostRef}
        className="mermaid-block loading"
        style={{ minHeight }}
        onDoubleClick={onDoubleClick}
      >
        <pre className="mermaid-source">{block}</pre>
      </div>
    );
  }
  return (
    <div
      ref={previewHostRef}
      className="mermaid-block"
      style={{ minHeight }}
      onDoubleClick={onDoubleClick}
    >
      <div className="mermaid-svg" dangerouslySetInnerHTML={{ __html: svg }} />
    </div>
  );
}

