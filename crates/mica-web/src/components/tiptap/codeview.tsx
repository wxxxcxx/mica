// Code block NodeView (replication doc §9): language picker, copy, wrap
// toggle (localStorage view preference), Mermaid preview/source switch.
// The header is an overlay; code text keeps the exact padding of the
// rendered block so entering/leaving never shifts surrounding blocks.
import { useEffect, useRef, useState } from "react";
import { Extension } from "@tiptap/core";
import { NodeSelection, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import type { Node as PMNode } from "@tiptap/pm/model";
import { CodeBlockLowlight } from "@tiptap/extension-code-block-lowlight";
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react";

// This Tiptap version types NodeViewContent's `as` as "div" only; the
// codeBlock contentDOM must be the <code> element inside <pre>.
const CodeContent = NodeViewContent as React.ElementType;
import { Type, Check, Copy, Eye, WrapText } from "lucide-react";
import { isCaptionParagraph } from "./missing";
import { tr, type Lang } from "@/lib/i18n";
import { CODE_LANGUAGES, loadCodeWrap, saveCodeWrap } from "@/lib/blockTools";
import { errorMessage } from "@/lib/errorMessage";
import { useReadOnlyTick } from "./extensions";
import type { EditorHostRef } from "./host";
import { allowKeyboard, nodePos, useTapTracker } from "./tapmodel";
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

// Code blocks currently showing the Mermaid preview. Their source is
// not mounted as editable content, and the guard plugin below keeps
// the text cursor out of them entirely (no blind typing into hidden
// source). Keyed by node identity: unchanged nodes keep identity
// across transactions, and the NodeView re-registers on change.
const previewMermaidNodes = new Set<PMNode>();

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

export function makeMermaidGuard() {
  return Extension.create({
    name: "micaMermaidGuard",
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: new PluginKey("micaMermaidGuard"),
          appendTransaction(_transactions, _oldState, newState) {
            const { selection, doc } = newState;
            if (!(selection instanceof TextSelection)) return null;
            const $from = doc.resolve(selection.from);
            for (let depth = $from.depth; depth > 0; depth -= 1) {
              const node = $from.node(depth);
              if (node.type.name === "codeBlock" && previewMermaidNodes.has(node)) {
                return newState.tr.setSelection(
                  NodeSelection.create(doc, $from.before(depth)),
                );
              }
            }
            return null;
          },
          props: {
            handleTextInput(view) {
              const { selection } = view.state;
              // Typing over a selected preview block would replace it
              // with a paragraph; swallow printable input instead
              // (Backspace/Delete still remove the block, undoably).
              return (
                selection instanceof NodeSelection &&
                previewMermaidNodes.has(selection.node)
              );
            },
          },
        }),
      ];
    },
  });
}

function MermaidBlock({
  block,
  code,
  lang,
  minHeight,
  onDoubleClick,
  onMeasuredHeight,
}: {
  block: string;
  code: string;
  lang: Lang;
  /** Reserved height so preview/source toggling does not jump. */
  minHeight: number;
  onDoubleClick: () => void;
  onMeasuredHeight: (height: number) => void;
}) {
  const [svg, setSvg] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [theme, setTheme] = useState(
    () => document.documentElement.dataset.theme ?? "light",
  );
  const previewHostRef = useRef<HTMLDivElement>(null);

  // Re-render when the app theme flips (the SVG bakes in its palette).
  useEffect(() => {
    const observer = new MutationObserver(() => {
      setTheme(document.documentElement.dataset.theme ?? "light");
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "class"],
    });
    return () => observer.disconnect();
  }, []);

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
        const dark = document.documentElement.dataset.theme === "dark";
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

function CodeBlockView({ node, updateAttributes, editor, getPos, selected, hostRef }: ReactNodeViewProps & { hostRef: EditorHostRef }) {
  useReadOnlyTick(editor);
  const host = hostRef.current;
  const rawLanguage = String(node.attrs.language ?? "");
  const [language, ...restParts] = rawLanguage.split(/\s+/);
  const infoRest = restParts.join(" ");
  const isMermaid = language.toLowerCase() === "mermaid";
  const [preview, setPreview] = useState(isMermaid);
  const [previewHeight, setPreviewHeight] = useState(0);
  const [wrap, setWrap] = useState(loadCodeWrap);
  const [copied, setCopied] = useState(false);
  const [langQuery, setLangQuery] = useState("");
  const [langOpen, setLangOpen] = useState(false);
  const [captionOpen, setCaptionOpen] = useState(false);
  // Escape must really cancel: closing unmounts the input, whose
  // blur would otherwise save the cancelled text.
  const captionCancelledRef = useRef(false);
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
    previewMermaidNodes.delete(node);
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
              aria-label={tr(host.session.lang, "代码语言", "Code language")}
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
            aria-label={tr(host.session.lang, "选择代码语言", "Choose code language")}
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
                  placeholder={tr(host.session.lang, "搜索语言", "Search language")}
                  aria-label={tr(host.session.lang, "搜索语言", "Search language")}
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
                  <CommandEmpty>{tr(host.session.lang, "没有匹配的语言", "No matching language")}</CommandEmpty>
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
              label={preview ? tr(host.session.lang, "编辑源码", "Edit source") : tr(host.session.lang, "预览", "Preview")}
              className="size-[26px] text-muted-foreground transition-transform motion-safe:active:scale-90"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => (preview ? enterSource() : setPreview(true))}
            >
              <Eye className="size-3.5" />
            </TipButton>
          )}
          {!host.session.readOnly && (
          <TipButton
            label={tr(host.session.lang, "说明文字", "Caption")}
            aria-pressed={Boolean(captionNode)}
            className={`size-[26px] text-muted-foreground transition-transform motion-safe:active:scale-90 ${captionNode ? "bg-accent text-accent-foreground" : ""}`}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => { captionCancelledRef.current = false; setCaptionOpen((value) => !value); }}
          >
            <Type className="size-3.5" />
          </TipButton>
          )}
          <TipButton
            label={tr(host.session.lang, "自动换行", "Wrap code")}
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
            label={copied ? tr(host.session.lang, "已复制", "Copied") : tr(host.session.lang, "复制代码", "Copy code")}
            className="size-[26px] text-muted-foreground transition-transform motion-safe:active:scale-90"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              void (async () => {
                if (!navigator.clipboard?.writeText) {
                  host.ui.toast(
                    tr(host.session.lang, "无法访问剪贴板，请手动复制", "Clipboard unavailable; copy manually"),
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
                  host.ui.toast(
                    tr(host.session.lang, "无法访问剪贴板，请手动复制", "Clipboard unavailable; copy manually"),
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
      {captionOpen && !host.session.readOnly && (
        <div className="mica-code-caption-edit" contentEditable={false}>
          <input
            autoFocus
            defaultValue={captionNode?.node.textContent ?? ""}
            placeholder={tr(host.session.lang, "说明文字（块下斜体行）", "Caption (italic line below)")}
            aria-label={tr(host.session.lang, "说明文字", "Caption")}
            onBlur={(event) => { if (!captionCancelledRef.current) saveCaption(event.target.value); }}
            onKeyDown={(event) => {
              if (event.key === "Enter") (event.target as HTMLInputElement).blur();
              if (event.key === "Escape") { captionCancelledRef.current = true; setCaptionOpen(false); }
              event.stopPropagation();
            }}
            onMouseDown={(event) => event.stopPropagation()}
          />
        </div>
      )}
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
            lang={host.session.lang}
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
        <pre
          className={wrap ? "wrap" : undefined}
          style={isMermaid ? { minHeight: stableHeight } : undefined}
        >
          <CodeContent as="code" />
        </pre>
      )}
    </NodeViewWrapper>
  );
}

export function makeCodeBlock(hostRef: EditorHostRef, lowlight: unknown) {
  return CodeBlockLowlight.extend({
    addNodeView() {
      return ReactNodeViewRenderer((props) => <CodeBlockView {...props} hostRef={hostRef} />);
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
  }).configure({
    lowlight: lowlight as never,
    // Tab/Shift-Tab indent code by 2 spaces per line (AFFiNE
    // INDENT_SYMBOL), matching the Markdown indentation size.
    // Stock handler: caret inserts 2 spaces, a multi-line selection
    // indents every covered line, Shift-Tab strips up to 2 leading
    // spaces. Without this Tab fell through and focus left the editor.
    enableTabIndentation: true,
    tabSize: 2,
  });
}

