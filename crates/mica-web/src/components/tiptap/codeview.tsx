// Code block NodeView (replication doc §9): language picker, copy, wrap
// toggle (localStorage view preference), Mermaid preview/source switch.
// The header is an overlay; code text keeps the exact padding of the
// rendered block so entering/leaving never shifts surrounding blocks.
import { useEffect, useRef, useState } from "react";
import { CodeBlockLowlight } from "@tiptap/extension-code-block-lowlight";
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react";

// This Tiptap version types NodeViewContent's `as` as "div" only; the
// codeBlock contentDOM must be the <code> element inside <pre>.
const CodeContent = NodeViewContent as React.ElementType;
import { Type, Check, Copy, Eye, WrapText } from "lucide-react";
import { isCaptionParagraph } from "./missing";
import { tr, type Lang } from "@/lib/i18n";
import { CODE_LANGUAGES, loadCodeWrap, saveCodeWrap } from "@/lib/blockTools";
import type { CtxRef } from "./extensions";
import { Button } from "../ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "../ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { MotionIn, TipButton } from "./official";

let mermaidCounter = 0;

function MermaidBlock({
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

function CodeBlockView({ node, updateAttributes, editor, getPos, ctxRef }: ReactNodeViewProps & { ctxRef: CtxRef }) {
  const ctx = ctxRef.current;
  const rawLanguage = String(node.attrs.language ?? "");
  const [language, ...restParts] = rawLanguage.split(/\s+/);
  const infoRest = restParts.join(" ");
  const isMermaid = language.toLowerCase() === "mermaid";
  const [preview, setPreview] = useState(isMermaid);
  const [wrap, setWrap] = useState(loadCodeWrap);
  const [copied, setCopied] = useState(false);
  const [langQuery, setLangQuery] = useState("");
  const [langOpen, setLangOpen] = useState(false);
  const [captionOpen, setCaptionOpen] = useState(false);
  const [langSelected, setLangSelected] = useState("");
  const code = node.textContent;
  // Caption = italic paragraph directly below the code block (doc §9,
  // approved: semantics are an ordinary paragraph, no fence suffix).
  const captionNode = (() => {
    const pos = typeof getPos === "function" ? getPos() : undefined;
    if (pos === undefined) return null;
    const after = pos + node.nodeSize;
    const next = editor.state.doc.nodeAt(after);
    return isCaptionParagraph(next) ? { pos: after, node: next as NonNullable<typeof next> } : null;
  })();
  const saveCaption = (text: string) => {
    const pos = typeof getPos === "function" ? getPos() : undefined;
    if (pos === undefined) return;
    const after = pos + node.nodeSize;
    const trimmed = text.trim();
    const tr = editor.state.tr;
    if (!trimmed) {
      if (captionNode) tr.delete(captionNode.pos, captionNode.pos + captionNode.node.nodeSize);
    } else {
      const paragraph = editor.schema.nodes.paragraph.create(null, [
        editor.schema.text(trimmed, [editor.schema.marks.italic.create()]),
      ]);
      if (captionNode) tr.replaceWith(captionNode.pos, captionNode.pos + captionNode.node.nodeSize, paragraph);
      else tr.insert(after, paragraph);
    }
    editor.view.dispatch(tr);
    setCaptionOpen(false);
  };

  useEffect(() => {
    if (isMermaid) setPreview(true);
  }, [isMermaid]);
  const copiedTimerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    },
    [],
  );

  const languages = CODE_LANGUAGES.filter((entry) =>
    entry.toLowerCase().includes(langQuery.trim().toLowerCase()),
  );

  return (
    <NodeViewWrapper className="mica-code-block">
      <div className="mica-code-head" contentEditable={false}>
        <Popover
          open={langOpen}
          onOpenChange={(open) => {
            setLangOpen(open);
            if (!open) {
              setLangQuery("");
              setLangSelected("");
            }
          }}
        >
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="mica-code-lang-btn mono h-6 text-muted-foreground transition-transform motion-safe:active:scale-95"
              aria-expanded={langOpen}
              aria-label={tr(ctx.lang, "代码语言", "Code language")}
              onMouseDown={(event) => event.preventDefault()}
            >
              {language || "text"}
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            side="bottom"
            sideOffset={6}
            className="mica-command-popover w-52"
            aria-label={tr(ctx.lang, "选择代码语言", "Choose code language")}
            onCloseAutoFocus={(event) => event.preventDefault()}
          >
            <MotionIn>
              <Command
                shouldFilter={false}
                value={langSelected || language || "text"}
                onValueChange={setLangSelected}
                className="mica-command"
              >
                <CommandInput
                  autoFocus
                  value={langQuery}
                  placeholder={tr(ctx.lang, "搜索语言", "Search language")}
                  aria-label={tr(ctx.lang, "搜索语言", "Search language")}
                  onValueChange={(value) => {
                    setLangQuery(value);
                    const first = CODE_LANGUAGES.find((entry) =>
                      entry.toLowerCase().includes(value.trim().toLowerCase()),
                    );
                    if (first) setLangSelected(first);
                  }}
                  onKeyDown={(event) => event.stopPropagation()}
                />
                <CommandList className="max-h-[220px]">
                  <CommandEmpty>{tr(ctx.lang, "没有匹配的语言", "No matching language")}</CommandEmpty>
                  <CommandGroup>
                    {languages.map((entry) => (
                      <CommandItem
                        key={entry}
                        value={entry}
                        className="transition-colors"
                        onSelect={() => {
                          updateAttributes({
                            // "text" with an info-string rest must keep the
                            // text token, or the rest becomes the language.
                            language:
                              entry === "text"
                                ? infoRest
                                  ? `text ${infoRest}`
                                  : ""
                                : [entry, infoRest].filter(Boolean).join(" "),
                          });
                          setLangOpen(false);
                          setLangQuery("");
                        }}
                      >
                        <span className="mono">{entry}</span>
                        {entry === (language || "text") && <Check className="ml-auto size-3.5" />}
                      </CommandItem>
                    ))}
                  </CommandGroup>
                </CommandList>
              </Command>
            </MotionIn>
          </PopoverContent>
        </Popover>
        <span className="mica-code-actions">
          {isMermaid && (
            <TipButton
              label={preview ? tr(ctx.lang, "编辑源码", "Edit source") : tr(ctx.lang, "预览", "Preview")}
              className="size-[26px] text-muted-foreground transition-transform motion-safe:active:scale-90"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setPreview((value) => !value)}
            >
              <Eye className="size-3.5" />
            </TipButton>
          )}
          <TipButton
            label={tr(ctx.lang, "说明文字", "Caption")}
            aria-pressed={Boolean(captionNode)}
            className={`size-[26px] text-muted-foreground transition-transform motion-safe:active:scale-90 ${captionNode ? "bg-accent text-accent-foreground" : ""}`}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setCaptionOpen((value) => !value)}
          >
            <Type className="size-3.5" />
          </TipButton>
          <TipButton
            label={tr(ctx.lang, "自动换行", "Wrap code")}
            aria-pressed={wrap}
            className={`size-[26px] text-muted-foreground transition-transform motion-safe:active:scale-90 ${wrap ? "bg-accent text-accent-foreground" : ""}`}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              setWrap((value) => {
                saveCodeWrap(!value);
                return !value;
              });
            }}
          >
            <WrapText className="size-3.5" />
          </TipButton>
          <TipButton
            label={copied ? tr(ctx.lang, "已复制", "Copied") : tr(ctx.lang, "复制代码", "Copy code")}
            className="size-[26px] text-muted-foreground transition-transform motion-safe:active:scale-90"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              void (async () => {
                if (!navigator.clipboard?.writeText) {
                  ctx.onToast(
                    tr(ctx.lang, "无法访问剪贴板，请手动复制", "Clipboard unavailable; copy manually"),
                    "error",
                  );
                  return;
                }
                try {
                  await navigator.clipboard.writeText(code);
                  setCopied(true);
                  if (copiedTimerRef.current !== null) {
                    window.clearTimeout(copiedTimerRef.current);
                  }
                  copiedTimerRef.current = window.setTimeout(() => setCopied(false), 1400);
                } catch {
                  ctx.onToast(
                    tr(ctx.lang, "无法访问剪贴板，请手动复制", "Clipboard unavailable; copy manually"),
                    "error",
                  );
                }
              })();
            }}
          >
            {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
          </TipButton>
        </span>
      </div>
      {captionOpen && (
        <div className="mica-code-caption-edit" contentEditable={false}>
          <input
            autoFocus
            defaultValue={captionNode?.node.textContent ?? ""}
            placeholder={tr(ctx.lang, "说明文字（块下斜体行）", "Caption (italic line below)")}
            aria-label={tr(ctx.lang, "说明文字", "Caption")}
            onBlur={(event) => saveCaption(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") (event.target as HTMLInputElement).blur();
              if (event.key === "Escape") setCaptionOpen(false);
              event.stopPropagation();
            }}
            onMouseDown={(event) => event.stopPropagation()}
          />
        </div>
      )}
      {isMermaid && preview ? (
        <div contentEditable={false} onDoubleClick={() => setPreview(false)}>
          <MermaidBlock
            block={`\`\`\`mermaid\n${code}\n\`\`\``}
            code={code}
            lang={ctx.lang}
            onDoubleClick={() => setPreview(false)}
          />
          {/* Keep the editable content mounted (hidden) so the node stays
              a real codeBlock for selection/serialization. */}
          <pre className="mica-code-hidden" aria-hidden="true">
            <CodeContent as="code" />
          </pre>
        </div>
      ) : (
        <pre className={wrap ? "wrap" : undefined}>
          <CodeContent as="code" />
        </pre>
      )}
    </NodeViewWrapper>
  );
}

export function makeCodeBlock(ctxRef: CtxRef, lowlight: unknown) {
  return CodeBlockLowlight.extend({
    addNodeView() {
      return ReactNodeViewRenderer((props) => <CodeBlockView {...props} ctxRef={ctxRef} />);
    },
    // The stock renderer always uses a three-backtick fence, which
    // truncates code containing a ``` line of its own (the usual
    // four-backtick stock-note shape) on the next open. Pick a fence
    // longer than any backtick run that starts a content line.
    renderMarkdown(node, helpers) {
      const language = String(node.attrs?.language ?? "").replace(/`/g, "");
      const code = node.content?.length ? helpers.renderChildren(node.content) : "";
      let longest = 0;
      for (const line of code.split("\n")) {
        const run = /^[ \t]*(`+)/.exec(line);
        if (run) longest = Math.max(longest, run[1].length);
      }
      const fence = "`".repeat(Math.max(3, longest + 1));
      return code ? `${fence}${language}\n${code}\n${fence}` : `${fence}${language}\n\n${fence}`;
    },
  }).configure({ lowlight: lowlight as never });
}

