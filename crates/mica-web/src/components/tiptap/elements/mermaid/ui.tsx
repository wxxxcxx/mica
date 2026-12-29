// Mermaid UI: the rendered SVG preview block (theme-aware, height measured
// so source/preview toggling never shifts surrounding blocks).
import { useEffect, useRef, useState } from "react";
import { tr } from "@/lib/i18n";
import { useThemePreference, useTranslation } from "@/app/preferences";
import { errorMessage } from "@/lib/errorMessage";

let mermaidCounter = 0;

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

