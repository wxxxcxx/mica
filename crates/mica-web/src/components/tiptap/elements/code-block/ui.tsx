// Code block UI: language picker, copy button, horizontal scroll and the
// Mermaid preview/source switch overlay on a fixed-size code block.
import { useEffect, useRef, useState } from "react";
import { NodeViewContent, NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react";
// This Tiptap version types NodeViewContent's `as` as "div" only; the
// codeBlock contentDOM must be the <code> element inside <pre>.
const CodeContent = NodeViewContent as React.ElementType;
import { Check, Copy, Eye } from "lucide-react";
import { tr } from "@/lib/i18n";
import { useTranslation } from "@/app/preferences";
import { useToast } from "@/lib/toast";
import { CODE_LANGUAGES } from "@/lib/blockTools";
import { useReadOnlyTick } from "../../readOnlyGuard";
import type { EditorHostRef } from "../../host";
import { allowKeyboard, nodePos, useTapTracker } from "../../tapmodel";
import { Button } from "../../../ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "../../../ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "../../../ui/popover";
import { MotionIn, TipButton } from "../../official";
import { MermaidBlock } from "../mermaid/ui";
import { registerMermaidPreview, unregisterMermaidPreview } from "../mermaid/schema";

function CodeBlockView({ node, updateAttributes, editor, getPos, selected, hostRef }: ReactNodeViewProps & { hostRef: EditorHostRef }) {
  useReadOnlyTick(editor);
  const host = hostRef.current;
  const { lang } = useTranslation();
  const toast = useToast();
  const rawLanguage = String(node.attrs.language ?? "");
  const [language, ...restParts] = rawLanguage.split(/\s+/);
  const infoRest = restParts.join(" ");
  const isMermaid = language.toLowerCase() === "mermaid";
  const [preview, setPreview] = useState(isMermaid);
  const [previewHeight, setPreviewHeight] = useState(0);
  const [copied, setCopied] = useState(false);
  const [langQuery, setLangQuery] = useState("");
  const [langOpen, setLangOpen] = useState(false);
  const [langSelected, setLangSelected] = useState("");
  // Header actions show while the caret/selection is inside this
  // block: DOM focus sits on the editor root, so :focus-within on
  // the NodeView never fires and hover does not exist on touch.
  const [active, setActive] = useState(false);
  useEffect(() => {
    const update = () => {
      const pos = typeof getPos === "function" ? getPos() : undefined;
      if (pos === undefined) return;
      const { from, to } = editor.state.selection;
      setActive(editor.isFocused && from >= pos && to <= pos + node.nodeSize);
    };
    update();
    editor.on("selectionUpdate", update);
    editor.on("focus", update);
    editor.on("blur", update);
    return () => {
      editor.off("selectionUpdate", update);
      editor.off("focus", update);
      editor.off("blur", update);
    };
  }, [editor, getPos, node.nodeSize]);
  const code = node.textContent;
  useEffect(() => {
    if (isMermaid) setPreview(true);
  }, [isMermaid]);
  // Latest enterSource for the preview registry below (registered
  // once per node, but the closure captures code/getPos per render).
  const enterSourceRef = useRef<() => void>(() => undefined);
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
  // Height reserved in both Mermaid modes: the taller of the source
  // estimate (13.5px * 1.72 line-height + 34px head padding + 15px
  // bottom padding + borders) and the last measured preview, so
  // toggling preview/source never shifts surrounding blocks.
  const sourceHeight = Math.ceil(code.split("\n").length * 23.2 + 51);
  const stableHeight = Math.max(sourceHeight, previewHeight);
  const tap = useTapTracker(editor, getPos);
  // Mermaid preview is a rendered block: first tap selects it (no
  // keyboard), second tap — or the eye/edit button in the head —
  // opens the source with the caret at the end of the code.
  // Desktop keeps double-click for source. Toggling back to
  // preview re-selects the block via the guard plugin.
  const enterSource = () => {
    // Unregister before placing the caret: the guard plugin would
    // otherwise bounce the text selection back to a NodeSelection
    // (its effect cleanup only runs after the re-render).
    unregisterMermaidPreview(node);
    setPreview(false);
    const placeCaretAtEnd = () => {
      if (editor.isDestroyed) return;
      const pos = nodePos(getPos);
      if (pos === null) return;
      const current = editor.state.doc.nodeAt(pos);
      if (!current || current.type.name !== "codeBlock") return;
      allowKeyboard(editor);
      editor
        .chain()
        .focus()
        .setTextSelection(pos + 1 + current.textContent.length)
        .run();
    };
    placeCaretAtEnd();
    // Coming from a NodeSelection (Enter, second tap, double-click)
    // the caret above lands in the still-hidden source, and
    // ProseMirror's DOM-selection sync after the preview unmounts
    // pulls it back to the start of the block. Re-place it once the
    // source view has rendered so it stays at the end, as intended.
    requestAnimationFrame(placeCaretAtEnd);
  };
  useEffect(() => {
    enterSourceRef.current = enterSource;
  });
  useEffect(() => {
    if (!isMermaid || !preview) return;
    return registerMermaidPreview(node, () => enterSourceRef.current());
  }, [isMermaid, preview, node]);

  return (
    <NodeViewWrapper
      className="mica-code-block"
      data-active={active || undefined}
      data-selected={(isMermaid && preview && selected) || undefined}
    >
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
              disabled={host.session.readOnly}
              aria-label={tr(lang, "代码语言", "Code language")}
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
            aria-label={tr(lang, "选择代码语言", "Choose code language")}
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
                  placeholder={tr(lang, "搜索语言", "Search language")}
                  aria-label={tr(lang, "搜索语言", "Search language")}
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
                  <CommandEmpty>{tr(lang, "没有匹配的语言", "No matching language")}</CommandEmpty>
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
          {isMermaid && !host.session.readOnly && (
            <TipButton
              label={preview ? tr(lang, "编辑源码", "Edit source") : tr(lang, "预览", "Preview")}
              className="size-[26px] text-muted-foreground transition-transform motion-safe:active:scale-90"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => (preview ? enterSource() : setPreview(true))}
            >
              <Eye className="size-3.5" />
            </TipButton>
          )}
          <TipButton
            label={copied ? tr(lang, "已复制", "Copied") : tr(lang, "复制代码", "Copy code")}
            className="size-[26px] text-muted-foreground transition-transform motion-safe:active:scale-90"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              void (async () => {
                if (!navigator.clipboard?.writeText) {
                  toast(
                    tr(lang, "无法访问剪贴板，请手动复制", "Clipboard unavailable; copy manually"),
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
                  toast(
                    tr(lang, "无法访问剪贴板，请手动复制", "Clipboard unavailable; copy manually"),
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
      {isMermaid && preview ? (
        <div
          contentEditable={false}
          onPointerDown={tap.onPointerDown}
          onMouseDown={tap.onMouseDown}
          onClick={() => {
            if (host.session.readOnly) return;
            const decision = tap.decision("mermaid");
            if (decision === "select") tap.select();
            else if (decision === "edit") enterSource();
          }}
          onDoubleClick={() => { if (!host.session.readOnly) enterSource(); }}
        >
          <MermaidBlock
            block={`\`\`\`mermaid\n${code}\n\`\`\``}
            code={code}
            minHeight={stableHeight}
            onDoubleClick={() => { if (!host.session.readOnly) enterSource(); }}
            onMeasuredHeight={setPreviewHeight}
          />
          {/* The contentDOM stays mounted (ReactNodeView needs it)
              but hidden, inert and non-editable; the mermaid guard
              plugin additionally keeps the text cursor out of preview
              blocks, so the hidden source cannot be blind-typed. */}
          <pre className="mica-code-hidden" aria-hidden="true" inert>
            <CodeContent as="code" />
          </pre>
        </div>
      ) : (
        <pre style={isMermaid ? { minHeight: stableHeight } : undefined}>
          <CodeContent as="code" />
        </pre>
      )}
    </NodeViewWrapper>
  );
}

export function makeCodeBlockView(hostRef: EditorHostRef) {
  return (props: ReactNodeViewProps) => <CodeBlockView {...props} hostRef={hostRef} />;
}
