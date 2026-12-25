import { useEffect, useRef, useState } from "react";
import { renderInline, type InlineHandlers } from "@/lib/markdown";
import { tr } from "@/lib/i18n";
import type { Lang } from "@/lib/i18n";
import { cn } from "@/lib/utils";

type CalloutInfo = {
  kind: string;
  title: string;
  body: string[];
  icon: string;
  tone: string;
};

const CALLOUT_STYLES: Record<string, { icon: string; tone: string; zh: string; en: string }> = {
  note: { icon: "💡", tone: "note", zh: "提示", en: "Note" },
  info: { icon: "ℹ️", tone: "info", zh: "信息", en: "Info" },
  tip: { icon: "✨", tone: "tip", zh: "技巧", en: "Tip" },
  success: { icon: "✅", tone: "tip", zh: "完成", en: "Success" },
  warning: { icon: "⚠️", tone: "warning", zh: "注意", en: "Warning" },
  danger: { icon: "❗", tone: "danger", zh: "危险", en: "Danger" },
  error: { icon: "❗", tone: "danger", zh: "错误", en: "Error" },
  important: { icon: "📌", tone: "important", zh: "重要", en: "Important" },
  quote: { icon: "❝", tone: "quote", zh: "引用", en: "Quote" },
};

export function parseCallout(block: string, lang: Lang): CalloutInfo | null {
  const lines = block.split("\n");
  const first = lines[0]?.match(/^>\s*\[!([A-Za-z0-9_-]+)\]\s*(.*)$/);
  if (!first) return null;
  const kind = first[1].toLowerCase();
  const rest = first[2].trim();
  const style = CALLOUT_STYLES[kind] ?? { icon: "💡", tone: "note", zh: kind, en: kind };
  const continuation = lines.slice(1).map((line) => line.replace(/^>\s?/, "").trim()).filter(Boolean);
  const defaultTitle = tr(lang, style.zh, style.en);
  if (continuation.length > 0) {
    return {
      kind,
      title: rest || defaultTitle,
      body: continuation,
      icon: style.icon,
      tone: style.tone,
    };
  }
  return {
    kind,
    title: defaultTitle,
    body: rest ? [rest] : [],
    icon: style.icon,
    tone: style.tone,
  };
}

export function CalloutBlock({
  block,
  lang,
  onDoubleClick,
  onWiki,
  onTag,
}: {
  block: string;
  lang: Lang;
  onDoubleClick: () => void;
  onWiki: (target: string, embed: boolean) => void;
  onTag: (tag: string) => void;
}) {
  const info = parseCallout(block, lang);
  if (!info) return null;
  const handlers: InlineHandlers = { onWiki, onTag };
  return (
    <div className={cn("callout", `callout-${info.tone}`)} onDoubleClick={onDoubleClick}>
      <span className="ci">{info.icon}</span>
      <div className="callout-content">
        <strong className="callout-title">{info.title}</strong>
        {info.body.map((line, index) => (
          <p key={index}>{renderInline(line, handlers, `callout-${index}`)}</p>
        ))}
      </div>
    </div>
  );
}

const MATH_REPLACEMENTS: [RegExp, string][] = [
  [/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, "($1)/($2)"],
  [/\\sqrt\{([^{}]+)\}/g, "√($1)"],
  [/\\alpha\b/g, "α"],
  [/\\beta\b/g, "β"],
  [/\\gamma\b/g, "γ"],
  [/\\delta\b/g, "δ"],
  [/\\theta\b/g, "θ"],
  [/\\lambda\b/g, "λ"],
  [/\\mu\b/g, "μ"],
  [/\\pi\b/g, "π"],
  [/\\sigma\b/g, "σ"],
  [/\\omega\b/g, "ω"],
  [/\\sum\b/g, "∑"],
  [/\\prod\b/g, "∏"],
  [/\\int\b/g, "∫"],
  [/\\infty\b/g, "∞"],
  [/\\pm\b/g, "±"],
  [/\\times\b/g, "×"],
  [/\\cdot\b/g, "·"],
  [/\\le\b|\\leq\b/g, "≤"],
  [/\\ge\b|\\geq\b/g, "≥"],
  [/\\ne\b|\\neq\b/g, "≠"],
  [/\\approx\b/g, "≈"],
  [/\\to\b|\\rightarrow\b/g, "→"],
  [/\\left\b|\\right\b/g, ""],
];

const SUPERSCRIPT: Record<string, string> = {
  "0": "⁰",
  "1": "¹",
  "2": "²",
  "3": "³",
  "4": "⁴",
  "5": "⁵",
  "6": "⁶",
  "7": "⁷",
  "8": "⁸",
  "9": "⁹",
  n: "ⁿ",
  i: "ⁱ",
  x: "ˣ",
};

function formatMath(source: string): string {
  let out = source.trim();
  for (const [pattern, replacement] of MATH_REPLACEMENTS) {
    out = out.replace(pattern, replacement);
  }
  out = out.replace(/\^\{([^{}]+)\}|\^([0-9nix])/g, (_match, braced, single) => {
    const text = String(braced ?? single ?? "");
    const converted = [...text].map((ch) => SUPERSCRIPT[ch] ?? ch).join("");
    return converted === text ? `^${text}` : converted;
  });
  out = out.replace(/[{}]/g, "");
  return out.trim();
}

export function MathBlock({
  block,
  lang,
  onDoubleClick,
}: {
  block: string;
  lang: Lang;
  onDoubleClick: () => void;
}) {
  let source = block.trim();
  if (source.startsWith("$$")) source = source.slice(2);
  if (source.endsWith("$$")) source = source.slice(0, -2);
  source = source.trim();
  let rendered = "";
  let error: string | null = null;
  if (source) {
    try {
      rendered = formatMath(source);
      if (!rendered) {
        error = tr(lang, "公式无法格式化，已显示源码", "Formula could not be formatted; showing source");
        rendered = source;
      }
    } catch (err) {
      error =
        err instanceof Error
          ? err.message
          : tr(lang, "公式无法格式化，已显示源码", "Formula could not be formatted; showing source");
      rendered = source;
    }
  }
  return (
    <div className="math-block" onDoubleClick={onDoubleClick}>
      {source ? (
        <div className="math-render" role="math" aria-label={source}>
          {rendered}
        </div>
      ) : (
        <pre className="math-source">{block}</pre>
      )}
      {error && source && <pre className="math-source">{block}</pre>}
    </div>
  );
}

let mermaidCounter = 0;

export function MermaidBlock({
  block,
  code,
  lang,
  onDoubleClick,
}: {
  block: string;
  code: string;
  lang: Lang;
  onDoubleClick: () => void;
}) {
  const [svg, setSvg] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const idRef = useRef(`mica-mermaid-${++mermaidCounter}`);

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
        const dark = document.documentElement.dataset.theme === "dark";
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: dark ? "dark" : "default",
        });
        const rendered = await mermaid.render(idRef.current, code);
        if (!cancelled) {
          setSvg(rendered.svg);
          setLoading(false);
        }
      } catch (err) {
        if (!cancelled) {
          setSvg("");
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [code, lang]);

  if (error) {
    return (
      <div className="mermaid-block error" onDoubleClick={onDoubleClick}>
        <pre className="mermaid-source">{block}</pre>
        <p className="mermaid-error">{error}</p>
      </div>
    );
  }
  if (loading || !svg) {
    return (
      <div className="mermaid-block loading" onDoubleClick={onDoubleClick}>
        <pre className="mermaid-source">{block}</pre>
      </div>
    );
  }
  return (
    <div className="mermaid-block" onDoubleClick={onDoubleClick}>
      <div className="mermaid-svg" dangerouslySetInnerHTML={{ __html: svg }} />
      <details className="mermaid-details">
        <summary>{tr(lang, "Markdown 源码", "Markdown source")}</summary>
        <pre className="mermaid-source">{code}</pre>
      </details>
    </div>
  );
}
