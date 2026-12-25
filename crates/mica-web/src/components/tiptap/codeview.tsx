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
import { Check, Copy, Eye, WrapText } from "lucide-react";
import { tr } from "@/lib/i18n";
import { CODE_LANGUAGES, loadCodeWrap, saveCodeWrap } from "@/lib/blockTools";
import { MermaidBlock } from "../ExtensionBlocks";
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

function CodeBlockView({ node, updateAttributes, ctxRef }: ReactNodeViewProps & { ctxRef: CtxRef }) {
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
  const [langSelected, setLangSelected] = useState("");
  const code = node.textContent;

  useEffect(() => {
    if (isMermaid) setPreview(true);
  }, [isMermaid]);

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
                            language: entry === "text" ? infoRest : [entry, infoRest].filter(Boolean).join(" "),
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
              void navigator.clipboard?.writeText(code).then(() => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1400);
              });
            }}
          >
            {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
          </TipButton>
        </span>
      </div>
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
  }).configure({ lowlight: lowlight as never });
}

export function useCodeWrap() {
  const ref = useRef(loadCodeWrap());
  return ref.current;
}
