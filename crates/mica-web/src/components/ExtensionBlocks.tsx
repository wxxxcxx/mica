import { useEffect, useRef, useState } from "react";
import { renderInline, type InlineHandlers } from "@/lib/markdown";
import { tr } from "@/lib/i18n";
import type { Lang } from "@/lib/i18n";
import { formatMath } from "@/lib/math";
import { cn } from "@/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import { CALLOUT_TYPES } from "@/lib/blockTools";

type CalloutInfo = {
  kind: string;
  title: string;
  body: string[];
  icon: string;
  tone: string;
};

export const CALLOUT_STYLES: Record<string, { icon: string; tone: string; zh: string; en: string }> = {
  note: { icon: "💡", tone: "note", zh: "提示", en: "Note" },
  info: { icon: "ℹ️", tone: "info", zh: "信息", en: "Info" },
  tip: { icon: "✨", tone: "tip", zh: "技巧", en: "Tip" },
  success: { icon: "✅", tone: "tip", zh: "完成", en: "Success" },
  warning: { icon: "⚠️", tone: "warning", zh: "注意", en: "Warning" },
  caution: { icon: "🛑", tone: "danger", zh: "小心", en: "Caution" },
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
  void lang;
  // Title is inline and optional: never synthesize a default title.
  // A first-line rest only counts as title when body lines follow;
  // otherwise it is the body itself.
  if (continuation.length > 0) {
    return { kind, title: rest, body: continuation, icon: style.icon, tone: style.tone };
  }
  return { kind, title: "", body: rest ? [rest] : [], icon: style.icon, tone: style.tone };
}

export function CalloutBlock({
  block,
  lang,
  onDoubleClick,
  onWiki,
  onTag,
  isWikiResolved,
  onChangeType,
}: {
  block: string;
  lang: Lang;
  onDoubleClick: () => void;
  onWiki: (target: string, embed: boolean) => void;
  onTag: (tag: string) => void;
  isWikiResolved?: (target: string) => boolean;
  /** Specific tool: switch callout type from the icon (menu is an overlay). */
  onChangeType?: (type: string) => void;
}) {
  const info = parseCallout(block, lang);
  if (!info) return null;
  const handlers: InlineHandlers = { onWiki, onTag, isWikiResolved };
  return (
    <div className={cn("callout", `callout-${info.tone}`)} onDoubleClick={onDoubleClick}>
      {onChangeType ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="ci callout-icon-btn"
              title={tr(lang, "切换 Callout 类型", "Change callout type")}
              aria-label={tr(lang, "切换 Callout 类型", "Change callout type")}
              onClick={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}
            >
              {info.icon}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" onClick={(event) => event.stopPropagation()}>
            {CALLOUT_TYPES.map((type) => {
              const style = CALLOUT_STYLES[type];
              return (
                <DropdownMenuItem
                  key={type}
                  disabled={type === info.kind}
                  onSelect={() => onChangeType(type)}
                >
                  <span aria-hidden="true">{style.icon}</span>
                  <span>{tr(lang, style.zh, style.en)}</span>
                  <span className="callout-type-id">{type}</span>
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <span className="ci">{info.icon}</span>
      )}
      <div className="callout-content">
        {info.body.length === 0 && info.title && (
          <p>
            <strong className="callout-title">{info.title}</strong>
          </p>
        )}
        {info.body.map((line, index) => (
          <p key={index}>
            {index === 0 && info.title && (
              <>
                <strong className="callout-title">{info.title}</strong>{" "}
              </>
            )}
            {renderInline(line, handlers, `callout-${index}`)}
          </p>
        ))}
      </div>
    </div>
  );
}

export function MathBlock({
  block,
  lang,
  onDoubleClick,
}: {
  block: string;
  lang: Lang;
  onDoubleClick?: () => void;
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
    </div>
  );
}
