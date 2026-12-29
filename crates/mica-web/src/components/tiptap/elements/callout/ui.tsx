// Callout UI: block NodeView (icon dropdown, title formatting, body)
// and the type/emoji editor popover. Everything dispatches transactions.
import { Button } from "../../../ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../../../ui/dropdown-menu";
import { Input } from "../../../ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../../ui/tooltip";
import { CALLOUT_STYLES, CALLOUT_TYPES } from "@/lib/blockTools";
import { tr } from "@/lib/i18n";
import { useTranslation } from "@/app/preferences";
import { useReadOnlyTick } from "../../readOnlyGuard";
import type { EditorHostRef } from "../../host";
import type { ElementContext, ElementEditorContext } from "../../element-framework/definition";
import { NodeViewContent, NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react";
import { Bold, Code, Highlighter, Italic, Strikethrough } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { EmojiPicker } from "../../../EmojiPicker";
import { DropdownMenuItem } from "../../../ui/dropdown-menu";
import { calloutEmoji, calloutKind, setCalloutAttrs } from "./model";

/**
 * The callout editor popover: type list + emoji picker. Rendered
 * by the NodeView's icon dropdown (official shadcn DropdownMenu);
 * every pick dispatches a transaction.
 */
export function CalloutEditor({
  ctx,
  close,
}: {
  ctx: ElementContext;
  close: () => void;
}) {
  const { lang } = useTranslation();
  const kind = calloutKind(ctx);
  const emoji = calloutEmoji(ctx);
  return (
    <>
      {CALLOUT_TYPES.map((type) => (
        <DropdownMenuItem
          key={type}
          disabled={type === kind}
          onSelect={() => setCalloutAttrs(ctx, { kind: type })}
        >
          <span aria-hidden="true">{CALLOUT_STYLES[type].icon}</span>
          <span>{tr(lang, CALLOUT_STYLES[type].zh, CALLOUT_STYLES[type].en)}</span>
          <span className="callout-type-id">{type}</span>
        </DropdownMenuItem>
      ))}
      <div
        className="mica-callout-emoji"
        onKeyDown={(event) => event.stopPropagation()}
      >
        <EmojiPicker
          value={emoji}
          onPick={(picked) => {
            setCalloutAttrs(ctx, { emoji: picked });
            close();
          }}
          onRemove={() => {
            setCalloutAttrs(ctx, { emoji: "" });
            close();
          }}
        />
      </div>
    </>
  );
}

export function CalloutView({ node, updateAttributes, hostRef, editor, getPos }: ReactNodeViewProps & { hostRef: EditorHostRef }) {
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
              editor popover (./ui.tsx); the
              NodeView only renders it. Picks dispatch
              setNodeMarkup transactions on the block attrs. */}
          {(() => {
            const pos = typeof getPos === "function" ? getPos() : undefined;
            if (pos === undefined) return null;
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
            return <CalloutEditor ctx={ctx} close={() => setMenuOpen(false)} />;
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

export function makeCalloutView(hostRef: EditorHostRef) {
  return (props: ReactNodeViewProps) => <CalloutView {...props} hostRef={hostRef} />;
}
