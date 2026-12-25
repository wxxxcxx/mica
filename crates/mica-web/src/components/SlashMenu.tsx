import { useEffect, useRef } from "react";
import {
  CheckSquare,
  Code,
  Heading1,
  Heading2,
  Heading3,
  Link as LinkIcon,
  List,
  ListOrdered,
  Minus,
  Paperclip,
  Quote,
  Sigma,
  Sparkles,
  Table2,
  Tag,
  Type,
  Workflow,
} from "lucide-react";
import type { Lang } from "@/lib/i18n";
import { tr } from "@/lib/i18n";
import {
  slashGroupLabel,
  slashItemDesc,
  slashItemTitle,
  type SlashItemDef,
} from "@/lib/slash";
import { cn } from "@/lib/utils";
import { BodyPortal } from "./ui";

export type SlashMenuPosition = {
  left: number;
  top?: number;
  bottom?: number;
  maxHeight: number;
  placement: "above" | "below";
};

const ICONS: Record<string, React.ReactNode> = {
  h1: <Heading1 className="size-4" />,
  h2: <Heading2 className="size-4" />,
  h3: <Heading3 className="size-4" />,
  p: <Type className="size-4" />,
  quote: <Quote className="size-4" />,
  divider: <Minus className="size-4" />,
  ul: <List className="size-4" />,
  ol: <ListOrdered className="size-4" />,
  todo: <CheckSquare className="size-4" />,
  table: <Table2 className="size-4" />,
  code: <Code className="size-4" />,
  wikilink: <LinkIcon className="size-4" />,
  attachment: <Paperclip className="size-4" />,
  tag: <Tag className="size-4" />,
  mermaid: <Workflow className="size-4" />,
  math: <Sigma className="size-4" />,
  callout: <Sparkles className="size-4" />,
};

export function SlashMenu({
  lang,
  items,
  selected,
  position,
  onHover,
  onPick,
}: {
  lang: Lang;
  items: SlashItemDef[];
  selected: number;
  position: SlashMenuPosition;
  onHover: (index: number) => void;
  onPick: (index: number) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const selectedEl = listRef.current?.querySelector<HTMLElement>(`[data-slash-index="${selected}"]`);
    selectedEl?.scrollIntoView({ block: "nearest" });
  }, [selected, items]);

  let lastGroup: string | null = null;
  return (
    <BodyPortal>
    <div
      className={cn("slash-pop", `placement-${position.placement}`)}
      role="listbox"
      aria-label={tr(lang, "插入块", "Insert block")}
      style={{
        left: position.left,
        ...(position.top !== undefined ? { top: position.top } : {}),
        ...(position.bottom !== undefined ? { bottom: position.bottom } : {}),
        maxHeight: position.maxHeight,
      }}
      onMouseDown={(event) => event.preventDefault()}
    >
      {items.length === 0 && (
        <div className="slash-empty">
          {tr(lang, "没有匹配的块", "No matching blocks")}
          <br />
          {tr(lang, "换个关键词试试，如「表格」或 table", "Try another keyword, e.g. table")}
        </div>
      )}
      <div ref={listRef}>
        {items.map((item, index) => {
          const showGroup = item.group !== lastGroup;
          lastGroup = item.group;
          return (
            <div key={item.id}>
              {showGroup && (
                <div className="slash-group-label">{slashGroupLabel(item.group, lang)}</div>
              )}
              <button
                type="button"
                data-slash-index={index}
                role="option"
                aria-selected={index === selected}
                className={cn("slash-item", index === selected && "sel")}
                onMouseEnter={() => onHover(index)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onPick(index)}
              >
                <span className="slash-icon">{ICONS[item.id] ?? <Type className="size-4" />}</span>
                <span className="slash-main">
                  <span className="slash-title">{slashItemTitle(item, lang)}</span>
                  <span className="slash-desc">{slashItemDesc(item, lang)}</span>
                </span>
                <span className="slash-md mono">{item.md}</span>
              </button>
            </div>
          );
        })}
      </div>
      {items.length > 0 && (
        <div className="slash-foot">
          <span><kbd>↑</kbd><kbd>↓</kbd> {tr(lang, "选择", "Select")}</span>
          <span><kbd>Enter</kbd> {tr(lang, "插入", "Insert")}</span>
          <span><kbd>Esc</kbd> {tr(lang, "关闭", "Close")}</span>
        </div>
      )}
    </div>
    </BodyPortal>
  );
}
