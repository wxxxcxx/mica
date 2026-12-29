import { Button } from "../../../ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../../../ui/dropdown-menu";
import { calloutElement } from "./index";
import type { ElementEditorContext } from "../definition";
import { Input } from "../../../ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../../ui/tooltip";
import { joinCalloutEmoji, splitCalloutEmoji } from "../../missing";
import { useReadOnlyTick } from "../../extensions/readOnlyGuard";
import type { EditorHostRef } from "../../host";
import { CALLOUT_STYLES } from "@/lib/blockTools";
import { tr } from "@/lib/i18n";
import { useTranslation } from "@/app/preferences";
import { Node, mergeAttributes } from "@tiptap/core";
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react";
import { Bold, Code, Highlighter, Italic, Strikethrough } from "lucide-react";
import { useEffect, useRef, useState } from "react";

// ----------------------------------------------------------------- Callout
function CalloutView({ node, updateAttributes, hostRef, editor, getPos }: ReactNodeViewProps & { hostRef: EditorHostRef }) {
  useReadOnlyTick(editor);
  const host = hostRef.current;
  const { lang } = useTranslation();
  const kind = String(node.attrs.kind ?? "NOTE").toLowerCase();
  const emoji = String(node.attrs.emoji ?? "");
  const [menuOpen, setMenuOpen] = useState(false);
  // Title edits stay local and commit on blur / after a typing pause.
  // Committing every keystroke as a transaction broke IME composition
  // (the controlled value round-tripped through ProseMirror) and made
  // each character its own undo step.
  const attrTitle = String(node.attrs.title ?? "");
  const [title, setTitle] = useState(attrTitle);
  const titleRef = useRef(title);
  titleRef.current = title;
  const composingRef = useRef(false);
  const focusedRef = useRef(false);
  const commitTimerRef = useRef<number | null>(null);
  const commitTitle = () => {
    if (commitTimerRef.current !== null) {
      window.clearTimeout(commitTimerRef.current);
      commitTimerRef.current = null;
    }
    if (composingRef.current || editor.isDestroyed) return;
    if (titleRef.current !== attrTitle) {
      updateAttributes({ title: titleRef.current, inlineBody: false });
    }
  };
  const commitRef = useRef(commitTitle);
  commitRef.current = commitTitle;
  // External title change (undo, reload) syncs in when not editing.
  useEffect(() => {
    if (!focusedRef.current && !composingRef.current) setTitle(attrTitle);
  }, [attrTitle]);
  // Flush a pending title on unmount (note switch) if still possible.
  useEffect(
    () => () => {
      if (commitTimerRef.current !== null) {
        window.clearTimeout(commitTimerRef.current);
        commitTimerRef.current = null;
        commitRef.current();
      }
    },
    [],
  );
  const style = CALLOUT_STYLES[kind] ?? { icon: "💡", tone: "note", zh: kind, en: kind };
  // The title is a plain attribute edited through an <input>, outside
  // the ProseMirror selection, so the bubble menu can never see a title
  // selection. It gets its own floating format menu; marks are written
  // as Markdown delimiters into the title, which is exactly how the
  // callout header serialises (`> [!NOTE] **Title**`).
  const titleInputRef = useRef<HTMLInputElement>(null);
  const [titleSelection, setTitleSelection] = useState<{ start: number; end: number } | null>(null);
  const wrapTitleSelection = (marker: string) => {
    const selection = titleSelection;
    if (!selection || selection.start === selection.end) return;
    const { start, end } = selection;
    const selected = title.slice(start, end);
    let next: string;
    let nextStart: number;
    let nextEnd: number;
    if (selected.length > marker.length * 2 && selected.startsWith(marker) && selected.endsWith(marker)) {
      next = title.slice(0, start) + selected.slice(marker.length, -marker.length) + title.slice(end);
      nextStart = start;
      nextEnd = end - marker.length * 2;
    } else if (
      title.slice(start - marker.length, start) === marker &&
      title.slice(end, end + marker.length) === marker
    ) {
      next = title.slice(0, start - marker.length) + selected + title.slice(end + marker.length);
      nextStart = start - marker.length;
      nextEnd = end - marker.length;
    } else {
      next = `${title.slice(0, start)}${marker}${selected}${marker}${title.slice(end)}`;
      nextStart = start + marker.length;
      nextEnd = end + marker.length;
    }
    setTitle(next);
    titleRef.current = next;
    updateAttributes({ title: next, inlineBody: false });
    setTitleSelection({ start: nextStart, end: nextEnd });
    requestAnimationFrame(() => {
      titleInputRef.current?.focus();
      titleInputRef.current?.setSelectionRange(nextStart, nextEnd);
    });
  };
  const titleFormatButton = (label: string, marker: string, icon: React.ReactNode) => (
    <Tooltip key={marker}>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="size-8 transition-transform motion-safe:active:scale-90"
          aria-label={label}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => wrapTitleSelection(marker)}
        >
          {icon}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={6}>{label}</TooltipContent>
    </Tooltip>
  );
  return (
    <NodeViewWrapper className={`callout callout-${style.tone} mica-callout`}>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="ci callout-icon-btn transition-transform motion-safe:active:scale-90"
                contentEditable={false}
                disabled={host.session.readOnly}
                aria-label={tr(lang, "切换 Callout 类型 / 图标", "Change callout type / icon")}
              >
                {emoji || style.icon}
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={6}>
            {tr(lang, "切换 Callout 类型 / 图标", "Change callout type / icon")}
          </TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="start" className="mica-callout-menu">
          {/* Type + emoji editing is the callout element's
              editor popover (elements/callout); the
              NodeView only renders it. Picks dispatch
              setNodeMarkup transactions on the block attrs. */}
          {(() => {
            const pos = typeof getPos === "function" ? getPos() : undefined;
            const EditorComponent = calloutElement.editor;
            if (pos === undefined || !EditorComponent) return null;
            const block = { pos, node };
            const ctx: ElementEditorContext = {
              editor,
              host,
              hostRef,
              block,
              blocks: [block],
              range: { from: pos, to: pos + node.nodeSize },
              surface: "context",
            };
            return (
              <EditorComponent ctx={ctx} close={() => setMenuOpen(false)} />
            );
          })()}
        </DropdownMenuContent>
      </DropdownMenu>
      <div className="callout-content">
        <div className="mica-callout-title-wrap">
          {titleSelection && titleSelection.start !== titleSelection.end && (
            <div className="mica-callout-title-menu" role="toolbar" aria-label={tr(lang, "标题格式", "Title format")}>
              {titleFormatButton(tr(lang, "加粗", "Bold"), "**", <Bold className="size-4" />)}
              {titleFormatButton(tr(lang, "斜体", "Italic"), "*", <Italic className="size-4" />)}
              {titleFormatButton(tr(lang, "删除线", "Strikethrough"), "~~", <Strikethrough className="size-4" />)}
              {titleFormatButton(tr(lang, "高亮", "Highlight"), "==", <Highlighter className="size-4" />)}
              {titleFormatButton(tr(lang, "行内代码", "Inline code"), "`", <Code className="size-4" />)}
            </div>
          )}
          <Input
            ref={titleInputRef}
            className="mica-callout-title h-auto border-0 px-0 shadow-none focus-visible:ring-0 dark:bg-transparent"
            contentEditable={false}
            readOnly={host.session.readOnly}
            value={title}
            placeholder={tr(lang, style.zh, style.en)}
            aria-label={tr(lang, "Callout 标题", "Callout title")}
            onChange={(event) => {
              setTitle(event.target.value);
              if (composingRef.current) return;
              if (commitTimerRef.current !== null) window.clearTimeout(commitTimerRef.current);
              commitTimerRef.current = window.setTimeout(() => {
                commitTimerRef.current = null;
                commitRef.current();
              }, 500);
            }}
            onCompositionStart={() => {
              composingRef.current = true;
              if (commitTimerRef.current !== null) {
                window.clearTimeout(commitTimerRef.current);
                commitTimerRef.current = null;
              }
            }}
            onCompositionEnd={(event) => {
              composingRef.current = false;
              setTitle(event.currentTarget.value);
              titleRef.current = event.currentTarget.value;
              commitTimerRef.current = window.setTimeout(() => {
                commitTimerRef.current = null;
                commitRef.current();
              }, 500);
            }}
            onSelect={(event) => {
              const input = event.currentTarget;
              setTitleSelection({ start: input.selectionStart ?? 0, end: input.selectionEnd ?? 0 });
            }}
            onFocus={() => { focusedRef.current = true; }}
            onBlur={() => {
              focusedRef.current = false;
              setTitleSelection(null);
              commitTitle();
            }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
            onKeyUp={(event) => event.stopPropagation()}
          />
        </div>
        <NodeViewContent className="mica-callout-body" />
      </div>
    </NodeViewWrapper>
  );
}

export function makeCallout(hostRef: EditorHostRef) {
  return Node.create({
    name: "callout",
    group: "block",
    content: "block+",
    defining: true,
    priority: 1000,
    addAttributes() {
      return {
        kind: { default: "NOTE" },
        title: { default: "" },
        inlineBody: { default: false },
        emoji: { default: "" },
      };
    },
    parseHTML() {
      return [{ tag: 'div[data-type="callout"]' }];
    },
    renderHTML({ node, HTMLAttributes }) {
      return [
        "div",
        mergeAttributes(HTMLAttributes, {
          "data-type": "callout",
          "data-kind": String(node.attrs.kind).toLowerCase(),
        }),
        0,
      ];
    },
    addNodeView() {
      return ReactNodeViewRenderer((props) => <CalloutView {...props} hostRef={hostRef} />);
    },
    markdownTokenizer: {
      name: "callout",
      level: "block",
      start: (src: string) => src.search(/^>[ \t]?\[![A-Za-z][\w-]*\]/m),
      tokenize(src, _tokens, lexer) {
        const match = /^>[ \t]?\[!([A-Za-z][\w-]*)\][ \t]*([^\n]*)(?:\n((?:>[^\n]*(?:\n|$))*))?/.exec(src);
        if (!match) return undefined;
        const kind = match[1];
        const { emoji, rest } = splitCalloutEmoji(match[2].trim());
        const bodyRaw = (match[3] ?? "")
          .split("\n")
          .map((line) => line.replace(/^>[ \t]?/, ""))
          .join("\n")
          .replace(/\n+$/, "");
        const hasBody = bodyRaw.trim().length > 0;
        const title = hasBody ? rest : "";
        const body = hasBody ? bodyRaw : rest;
        const inlineBody = !hasBody && rest.length > 0;
        return {
          type: "callout",
          raw: match[0].replace(/\n$/, ""),
          kind,
          title,
          emoji,
          inlineBody,
          tokens: body ? lexer.blockTokens(`${body}\n`) : [],
        };
      },
    },
    parseMarkdown(token, helpers) {
      const content = helpers.parseChildren(token.tokens ?? []);
      return {
        type: "callout",
        attrs: { kind: token.kind, title: token.title, emoji: token.emoji ?? "", inlineBody: token.inlineBody },
        content: content.length ? content : [{ type: "paragraph" }],
      };
    },
    renderMarkdown(node, helpers) {
      const { kind, title, inlineBody, emoji } = node.attrs ?? {};
      const body = helpers.renderChildren(node.content ?? [], "\n\n").replace(/\n+$/, "");
      const singleLine =
        inlineBody &&
        !title &&
        (node.content ?? []).length === 1 &&
        node.content?.[0].type === "paragraph" &&
        !body.includes("\n");
      if (singleLine) {
        const head = joinCalloutEmoji(String(emoji ?? ""), body);
        return `> [!${kind}]${head ? ` ${head}` : ""}`;
      }
      const head = joinCalloutEmoji(String(emoji ?? ""), String(title ?? ""));
      const header = `> [!${kind}]${head ? ` ${head}` : ""}`;
      if (!body) return header;
      const quoted = body
        .split("\n")
        .map((line) => (line ? `> ${line}` : ">"))
        .join("\n");
      return `${header}\n${quoted}`;
    },
  });
}
