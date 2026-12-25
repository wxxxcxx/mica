// UI layer for the Tiptap editor (batch 3): block menu (shared by drag
// handle, right-click and mobile long-press), selection bubble menu, slash
// menu, table row/column handles, mobile keyboard toolbar. Menus are the
// official shadcn DropdownMenu/ContextMenu/Dialog/Command/Popover/
// ToggleGroup/Tooltip/Button vendored in components/ui (no hand-rolled
// imitations); every floating tool is an overlay and never changes
// block layout (size-stability hard constraint).
import { forwardRef, useEffect, useImperativeHandle, useState } from "react";
import type { Editor } from "@tiptap/core";
import { Extension } from "@tiptap/core";
import { PluginKey } from "@tiptap/pm/state";
import { Suggestion, type SuggestionProps } from "@tiptap/suggestion";
import { ReactRenderer } from "@tiptap/react";
import {
  Bold,
  Code,
  Copy,
  Eraser,
  FileCode2,
  Highlighter,
  Italic,
  Link as LinkIcon,
  ListTodo,
  Plus,
  Sigma,
  Strikethrough,
  Trash2,
  Type,
} from "lucide-react";
import { tr, type Lang } from "@/lib/i18n";
import { SLASH_ITEMS, filterSlashItems, slashGroupLabel, slashItemDesc, slashItemTitle, type SlashItemDef } from "@/lib/slash";
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "../ui/context-menu";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "../ui/dropdown-menu";
import {
  blockMarkdown,
  currentBlock,
  deleteBlock,
  duplicateBlock,
  insertParagraphAfter,
  moveBlock,
  turnInto,
  type BlockRef,
  type TurnIntoId,
} from "./blockops";
import type { EditorCtx } from "./extensions";
import { Button } from "../ui/button";
import { CommandEmpty, CommandGroup, CommandItem, CommandList, CommandShortcut } from "../ui/command";
import { Input } from "../ui/input";
import { Separator } from "../ui/separator";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";
import { MotionIn, SuggestionShell, TipButton } from "./official";

export type BlockMenuActions = {
  onSourceEdit: (block: BlockRef) => void;
  onConvertToPage: (block: BlockRef) => void;
  onMoveTo: (block: BlockRef) => void;
};

const TURN_INTO: { id: TurnIntoId; zh: string; en: string }[] = [
  { id: "p", zh: "段落", en: "Paragraph" },
  { id: "h1", zh: "标题 1", en: "Heading 1" },
  { id: "h2", zh: "标题 2", en: "Heading 2" },
  { id: "h3", zh: "标题 3", en: "Heading 3" },
  { id: "ul", zh: "无序列表", en: "Bulleted list" },
  { id: "ol", zh: "有序列表", en: "Numbered list" },
  { id: "todo", zh: "待办", en: "To-do" },
  { id: "quote", zh: "引用", en: "Quote" },
  { id: "callout", zh: "Callout", en: "Callout" },
  { id: "code", zh: "代码块", en: "Code block" },
];

async function copyText(text: string, ctx: EditorCtx) {
  try {
    await navigator.clipboard.writeText(text);
    ctx.onToast(tr(ctx.lang, "已复制", "Copied"), "success");
  } catch {
    ctx.onToast(tr(ctx.lang, "无法访问剪贴板，请用快捷键", "Clipboard unavailable; use the shortcut"), "error");
  }
}

/** Shared menu body; `variant` picks shadcn Dropdown vs Context primitives. */
export function BlockMenuItems({
  editor,
  block,
  ctx,
  actions,
  variant,
}: {
  editor: Editor;
  block: BlockRef;
  ctx: EditorCtx;
  actions: BlockMenuActions;
  variant: "dropdown" | "context";
}) {
  const Item = variant === "dropdown" ? DropdownMenuItem : ContextMenuItem;
  const Sep = variant === "dropdown" ? DropdownMenuSeparator : ContextMenuSeparator;
  const Sub = variant === "dropdown" ? DropdownMenuSub : ContextMenuSub;
  const SubTrigger = variant === "dropdown" ? DropdownMenuSubTrigger : ContextMenuSubTrigger;
  const SubContent = variant === "dropdown" ? DropdownMenuSubContent : ContextMenuSubContent;
  const { selection } = editor.state;
  const hasSelection = !selection.empty && selection.from >= block.pos && selection.to <= block.pos + block.node.nodeSize;
  const selectedText = hasSelection
    ? editor.state.doc.textBetween(selection.from, selection.to, "\n")
    : null;
  const isList = ["bulletList", "orderedList", "taskList"].includes(block.node.type.name);

  return (
    <>
      <Item
        onSelect={() => {
          if (selectedText !== null) {
            void copyText(selectedText, ctx);
            editor.chain().focus().deleteSelection().run();
          } else {
            void copyText(blockMarkdown(editor, block), ctx);
            deleteBlock(editor, block);
          }
        }}
      >
        {tr(ctx.lang, "剪切", "Cut")}
      </Item>
      <Item
        onSelect={() =>
          void copyText(selectedText ?? blockMarkdown(editor, block), ctx)
        }
      >
        {tr(ctx.lang, "复制", "Copy")}
      </Item>
      <Item
        onSelect={() => {
          void navigator.clipboard
            ?.readText()
            .then((text) => {
              if (text) {
                editor.chain().focus().insertContent(text, { contentType: "markdown" }).run();
              }
            })
            .catch(() =>
              ctx.onToast(
                tr(ctx.lang, "无法读取剪贴板，请用 Cmd/Ctrl+V", "Clipboard read blocked; use Cmd/Ctrl+V"),
                "error",
              ),
            );
        }}
      >
        {tr(ctx.lang, "粘贴", "Paste")}
      </Item>
      <Sep />
      <Sub>
        <SubTrigger>{tr(ctx.lang, "转换为", "Turn into")}</SubTrigger>
        <SubContent>
          {TURN_INTO.map((entry) => (
            <Item key={entry.id} onSelect={() => turnInto(editor, block, entry.id)}>
              {tr(ctx.lang, entry.zh, entry.en)}
            </Item>
          ))}
        </SubContent>
      </Sub>
      <Item onSelect={() => actions.onConvertToPage(block)}>
        {tr(ctx.lang, "转换为页面", "Turn into page")}
      </Item>
      <Item onSelect={() => actions.onMoveTo(block)}>
        {tr(ctx.lang, "移动到…", "Move to…")}
      </Item>
      <Sep />
      <Item onSelect={() => insertParagraphAfter(editor, block)}>
        {tr(ctx.lang, "在下方插入块", "Insert block below")}
      </Item>
      <Item onSelect={() => moveBlock(editor, block, -1)}>{tr(ctx.lang, "上移块", "Move up")}</Item>
      <Item onSelect={() => moveBlock(editor, block, 1)}>{tr(ctx.lang, "下移块", "Move down")}</Item>
      <Item onSelect={() => duplicateBlock(editor, block)}>{tr(ctx.lang, "复制块", "Duplicate")}</Item>
      <Item onSelect={() => void copyText(blockMarkdown(editor, block), ctx)}>
        {tr(ctx.lang, "复制为 Markdown", "Copy as Markdown")}
      </Item>
      {isList && (
        <>
          <Sep />
          <Item
            onSelect={() => {
              editor.chain().focus().splitListItem(
                block.node.type.name === "taskList" ? "taskItem" : "listItem",
              ).run();
            }}
          >
            {tr(ctx.lang, "添加列表项", "Add list item")}
          </Item>
          <Item onSelect={() => editor.chain().focus().sinkListItem(
            block.node.type.name === "taskList" ? "taskItem" : "listItem",
          ).run()}>
            {tr(ctx.lang, "缩进列表项", "Indent item")}
          </Item>
          <Item onSelect={() => editor.chain().focus().liftListItem(
            block.node.type.name === "taskList" ? "taskItem" : "listItem",
          ).run()}>
            {tr(ctx.lang, "取消缩进", "Outdent item")}
          </Item>
        </>
      )}
      <Sep />
      <Item onSelect={() => actions.onSourceEdit(block)}>
        {tr(ctx.lang, "源码编辑此块", "Edit block source")}
      </Item>
      <Item
        className="text-destructive"
        onSelect={() => deleteBlock(editor, block)}
      >
        {tr(ctx.lang, "删除", "Delete")}
      </Item>
    </>
  );
}

// ---------------------------------------------------------- selection menu
/** Replication doc §5.1: only where inline marks can land. */
export function selectionMenuShouldShow(editor: Editor): boolean {
  const { selection, doc } = editor.state;
  if (selection.empty) return false;
  if (editor.isActive("codeBlock") || editor.isActive("inlineMath") || editor.isActive("blockMath")) {
    return false;
  }
  const $from = doc.resolve(selection.from);
  const $to = doc.resolve(selection.to);
  // Cross-block selections get no inline menu (block selection handles them).
  if ($from.parent !== $to.parent) return false;
  if (!$from.parent.isTextblock) return false;
  return true;
}

export function SelectionToolbar({ editor, ctx }: { editor: Editor; ctx: EditorCtx }) {
  const [linkMode, setLinkMode] = useState(false);
  const [linkUrl, setLinkUrl] = useState("");
  const [, setTick] = useState(0);
  const inCode = editor.isActive("code");
  const run = (fn: () => void) => () => {
    fn();
    setTick((v) => v + 1);
  };
  const toggle = (
    value: string,
    label: string,
    onClick: () => void,
    icon: React.ReactNode,
  ) => (
    <Tooltip key={value}>
      <TooltipTrigger asChild>
        <ToggleGroupItem
          value={value}
          aria-label={label}
          className="size-8 min-w-8 px-0 transition-transform motion-safe:active:scale-90"
          onMouseDown={(event) => event.preventDefault()}
          onClick={run(onClick)}
        >
          {icon}
        </ToggleGroupItem>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={6}>{label}</TooltipContent>
    </Tooltip>
  );
  const active = [
    editor.isActive("bold") && "bold",
    editor.isActive("italic") && "italic",
    editor.isActive("strike") && "strike",
    editor.isActive("highlight") && "highlight",
    inCode && "code",
    editor.isActive("link") && "link",
  ].filter(Boolean) as string[];

  if (linkMode) {
    const wikiMatches = ctx.allNotes
      .filter((note) => {
        const stem = (note.path.split("/").pop() ?? "").replace(/\.md$/i, "");
        return !linkUrl || stem.toLowerCase().includes(linkUrl.toLowerCase()) || note.title.toLowerCase().includes(linkUrl.toLowerCase());
      })
      .slice(0, 5);
    return (
      <MotionIn>
        <div className="mica-sel-toolbar" role="toolbar">
          <Input
            autoFocus
            value={linkUrl}
            className="h-8 w-52"
            placeholder={tr(ctx.lang, "链接 URL 或笔记名", "URL or note name")}
            aria-label={tr(ctx.lang, "链接", "Link")}
            onChange={(event) => setLinkUrl(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                const url = linkUrl.trim();
                if (url) editor.chain().focus().extendMarkRange("link").setLink({ href: url }).run();
                setLinkMode(false);
              } else if (event.key === "Escape") {
                setLinkMode(false);
              }
              event.stopPropagation();
            }}
          />
          {wikiMatches.length > 0 && <Separator orientation="vertical" className="h-5" />}
          {wikiMatches.map((note) => {
            const stem = (note.path.split("/").pop() ?? "").replace(/\.md$/i, "");
            return (
              <Button
                key={note.path}
                type="button"
                variant="ghost"
                size="xs"
                className="text-primary transition-transform motion-safe:active:scale-95"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  const { from, to } = editor.state.selection;
                  const label = editor.state.doc.textBetween(from, to);
                  editor
                    .chain()
                    .focus()
                    .deleteRange({ from, to })
                    .insertContent({
                      type: "wikiLink",
                      attrs: { target: stem, heading: null, alias: label && label !== stem ? label : null },
                    })
                    .run();
                  setLinkMode(false);
                }}
              >
                [[{stem}]]
              </Button>
            );
          })}
        </div>
      </MotionIn>
    );
  }
  return (
    <MotionIn>
      <div className="mica-sel-toolbar" role="toolbar" aria-label={tr(ctx.lang, "行内格式", "Inline format")}>
        <ToggleGroup
          type="multiple"
          value={active}
          onValueChange={() => undefined}
          spacing={2}
          aria-label={tr(ctx.lang, "行内格式", "Inline format")}
        >
          {!inCode && toggle("bold", tr(ctx.lang, "加粗", "Bold"), () => editor.chain().focus().toggleBold().run(), <Bold className="size-4" />)}
          {!inCode && toggle("italic", tr(ctx.lang, "斜体", "Italic"), () => editor.chain().focus().toggleItalic().run(), <Italic className="size-4" />)}
          {!inCode && toggle("strike", tr(ctx.lang, "删除线", "Strikethrough"), () => editor.chain().focus().toggleStrike().run(), <Strikethrough className="size-4" />)}
          {!inCode && toggle("highlight", tr(ctx.lang, "高亮", "Highlight"), () => editor.chain().focus().toggleHighlight().run(), <Highlighter className="size-4" />)}
          {toggle("code", tr(ctx.lang, "行内代码", "Inline code"), () => editor.chain().focus().toggleCode().run(), <Code className="size-4" />)}
          {!inCode && toggle("link", tr(ctx.lang, "链接", "Link"), () => {
            setLinkUrl(String(editor.getAttributes("link").href ?? ""));
            setLinkMode(true);
          }, <LinkIcon className="size-4" />)}
        </ToggleGroup>
        {!inCode && (
          <>
            <Separator orientation="vertical" className="h-5" />
            <TipButton
              label={tr(ctx.lang, "行内公式", "Inline math")}
              className="size-8 transition-transform motion-safe:active:scale-90"
              onMouseDown={(event) => event.preventDefault()}
              onClick={run(() => {
                const { from, to } = editor.state.selection;
                const latex = editor.state.doc.textBetween(from, to) || "x^2";
                editor.chain().focus().deleteRange({ from, to })
                  .insertContent({ type: "inlineMath", attrs: { latex } }).run();
              })}
            >
              <Sigma className="size-4" />
            </TipButton>
            <TipButton
              label={tr(ctx.lang, "清除格式", "Clear format")}
              className="size-8 transition-transform motion-safe:active:scale-90"
              onMouseDown={(event) => event.preventDefault()}
              onClick={run(() => editor.chain().focus().unsetAllMarks().run())}
            >
              <Eraser className="size-4" />
            </TipButton>
          </>
        )}
      </div>
    </MotionIn>
  );
}

// ------------------------------------------------------------------- slash
type SlashEntry = { item: SlashItemDef } | { action: "duplicate" | "delete"; zh: string; en: string };

function runSlash(editor: Editor, range: { from: number; to: number }, entry: SlashEntry, ctx: EditorCtx) {
  const chain = editor.chain().focus().deleteRange(range);
  if ("action" in entry) {
    chain.run();
    const block = currentBlock(editor);
    if (!block) return;
    if (entry.action === "duplicate") duplicateBlock(editor, block);
    else deleteBlock(editor, block);
    return;
  }
  switch (entry.item.id) {
    case "h1": chain.setHeading({ level: 1 }).run(); break;
    case "h2": chain.setHeading({ level: 2 }).run(); break;
    case "h3": chain.setHeading({ level: 3 }).run(); break;
    case "p": chain.setParagraph().run(); break;
    case "quote": chain.setBlockquote().run(); break;
    case "divider": chain.setHorizontalRule().run(); break;
    case "ul": chain.toggleBulletList().run(); break;
    case "ol": chain.toggleOrderedList().run(); break;
    case "todo": chain.toggleTaskList().run(); break;
    case "table": chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(); break;
    case "code": chain.setCodeBlock().run(); break;
    case "mermaid": chain.setCodeBlock({ language: "mermaid" }).insertContent("graph LR\n  A --> B").run(); break;
    case "math": chain.insertContent({ type: "blockMath", attrs: { latex: "E = mc^2" } }).run(); break;
    case "callout": {
      chain.run();
      const block = currentBlock(editor);
      if (block) turnInto(editor, block, "callout");
      break;
    }
    case "wikilink": chain.insertContent("[[ ").run(); break;
    case "attachment": chain.insertContent("![[ ").run(); break;
    case "tag": chain.insertContent("#").run(); break;
    default: chain.run();
  }
  void ctx;
}

const SlashList = forwardRef<
  { onKeyDown: (event: KeyboardEvent) => boolean },
  { items: SlashEntry[]; command: (entry: SlashEntry) => void; lang: Lang }
>(function SlashList({ items, command, lang }, ref) {
  const [selected, setSelected] = useState(0);
  useEffect(() => setSelected(0), [items]);
  useImperativeHandle(ref, () => ({
    onKeyDown(event) {
      if (event.key === "ArrowDown") { setSelected((v) => (items.length ? (v + 1) % items.length : 0)); return true; }
      if (event.key === "ArrowUp") { setSelected((v) => (items.length ? (v - 1 + items.length) % items.length : 0)); return true; }
      if ((event.key === "Enter" || event.key === "Tab") && items[selected]) { command(items[selected]); return true; }
      return false;
    },
  }));
  const keyOf = (entry: SlashEntry) => ("item" in entry ? entry.item.id : `action-${entry.action}`);
  const groups: { id: string; heading: string; entries: { entry: SlashEntry; index: number }[] }[] = [];
  items.forEach((entry, index) => {
    const group = "item" in entry ? entry.item.group : "action";
    let bucket = groups.find((g) => g.id === group);
    if (!bucket) {
      bucket = {
        id: group,
        heading: group === "action"
          ? tr(lang, "动作", "Actions")
          : slashGroupLabel(group as SlashItemDef["group"], lang),
        entries: [],
      };
      groups.push(bucket);
    }
    bucket.entries.push({ entry, index });
  });
  return (
    <SuggestionShell
      label={tr(lang, "插入块", "Insert block")}
      value={items[selected] ? keyOf(items[selected]) : ""}
      onValueChange={(value) => {
        const index = items.findIndex((entry) => keyOf(entry) === value);
        if (index >= 0) setSelected(index);
      }}
      className="mica-slash-popover"
    >
      <CommandList className="max-h-[340px]">
        <CommandEmpty>{tr(lang, "没有匹配的块", "No matching blocks")}</CommandEmpty>
        {groups.map((group) => (
          <CommandGroup key={group.id} heading={group.heading}>
            {group.entries.map(({ entry, index }) => {
              const label = "item" in entry ? slashItemTitle(entry.item, lang) : tr(lang, entry.zh, entry.en);
              const desc = "item" in entry ? slashItemDesc(entry.item, lang) : "";
              const md = "item" in entry ? entry.item.md : "";
              return (
                <CommandItem
                  key={keyOf(entry)}
                  value={keyOf(entry)}
                  onMouseEnter={() => setSelected(index)}
                  onSelect={() => command(entry)}
                  className="transition-colors"
                >
                  <span className="mica-slash-main">
                    <span>{label}</span>
                    {desc && <span className="mica-slash-desc">{desc}</span>}
                  </span>
                  {md && <CommandShortcut className="mono">{md}</CommandShortcut>}
                </CommandItem>
              );
            })}
          </CommandGroup>
        ))}
      </CommandList>
    </SuggestionShell>
  );
});

export function makeSlash(ctxRef: { current: EditorCtx }) {
  return Extension.create({
    name: "micaSlash",
    addProseMirrorPlugins() {
      const editor = this.editor as Editor;
      let renderer: ReactRenderer<{ onKeyDown: (event: KeyboardEvent) => boolean }> | null = null;
      let unmount: (() => void) | null = null;
      return [
        Suggestion<SlashEntry, SlashEntry>({
          editor,
          char: "/",
          pluginKey: new PluginKey("micaSlash"),
          startOfLine: true,
          allowSpaces: false,
          items: ({ query }) => {
            const items: SlashEntry[] = filterSlashItems(query, ctxRef.current.lang).map((item) => ({ item }));
            const q = query.toLowerCase();
            if (!q || "duplicate".includes(q) || "复制".includes(q)) {
              items.push({ action: "duplicate", zh: "复制当前块", en: "Duplicate block" });
            }
            if (!q || "delete".includes(q) || "删除".includes(q)) {
              items.push({ action: "delete", zh: "删除当前块", en: "Delete block" });
            }
            return items;
          },
          command: ({ editor: ed, range, props }) => runSlash(ed, range, props, ctxRef.current),
          render: () => ({
            onStart(props: SuggestionProps<SlashEntry, SlashEntry>) {
              renderer = new ReactRenderer(SlashList, {
                props: { items: props.items, command: props.command, lang: ctxRef.current.lang },
                editor: props.editor,
              });
              unmount = props.mount?.(renderer.element as HTMLElement) ?? null;
            },
            onUpdate(props: SuggestionProps<SlashEntry, SlashEntry>) {
              renderer?.updateProps({ items: props.items, command: props.command, lang: ctxRef.current.lang });
            },
            onKeyDown({ event }) {
              if (event.key === "Escape") return true;
              return renderer?.ref?.onKeyDown(event) ?? false;
            },
            onExit() {
              unmount?.();
              renderer?.destroy();
              renderer = null;
              unmount = null;
            },
          }),
        }),
      ];
    },
  });
}

// ------------------------------------------------------------- mobile bar
export function MobileToolbar({ editor, ctx }: { editor: Editor; ctx: EditorCtx }) {
  const [bottom, setBottom] = useState(0);
  const [focused, setFocused] = useState(false);
  const [, setTick] = useState(0);
  useEffect(() => {
    const vv = window.visualViewport;
    const update = () => {
      if (!vv) return;
      setBottom(Math.max(0, window.innerHeight - vv.height - vv.offsetTop));
    };
    update();
    vv?.addEventListener("resize", update);
    vv?.addEventListener("scroll", update);
    const onFocus = () => setFocused(editor.isFocused);
    const onBlur = () => setFocused(false);
    const onTransaction = () => setTick((v) => v + 1);
    editor.on("focus", onFocus);
    editor.on("blur", onBlur);
    editor.on("transaction", onTransaction);
    return () => {
      vv?.removeEventListener("resize", update);
      vv?.removeEventListener("scroll", update);
      editor.off("focus", onFocus);
      editor.off("blur", onBlur);
      editor.off("transaction", onTransaction);
    };
  }, [editor]);
  if (!focused) return null;
  const btn = (label: string, onClick: () => void, icon: React.ReactNode, active = false) => (
    <TipButton
      label={label}
      side="top"
      aria-pressed={active || undefined}
      className={`size-[38px] shrink-0 transition-transform motion-safe:active:scale-90 ${active ? "bg-accent text-accent-foreground" : ""}`}
      onMouseDown={(event) => event.preventDefault()}
      onTouchStart={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {icon}
    </TipButton>
  );
  const insert = (text: string) => editor.chain().focus().insertContent(text).run();
  return (
    <div className="mica-mobile-toolbar" style={{ bottom }} role="toolbar" aria-label={tr(ctx.lang, "编辑工具栏", "Editor toolbar")}>
      {btn(tr(ctx.lang, "插入块", "Insert block"), () => insert("/"), <Plus className="size-4" />)}
      {btn(tr(ctx.lang, "加粗", "Bold"), () => editor.chain().focus().toggleBold().run(), <Bold className="size-4" />, editor.isActive("bold"))}
      {btn(tr(ctx.lang, "斜体", "Italic"), () => editor.chain().focus().toggleItalic().run(), <Italic className="size-4" />, editor.isActive("italic"))}
      {btn(tr(ctx.lang, "行内代码", "Code"), () => editor.chain().focus().toggleCode().run(), <Code className="size-4" />, editor.isActive("code"))}
      <Separator orientation="vertical" className="mx-0.5 h-6 shrink-0 self-center" />
      {btn(tr(ctx.lang, "待办", "To-do"), () => editor.chain().focus().toggleTaskList().run(), <ListTodo className="size-4" />, editor.isActive("taskList"))}
      {btn(tr(ctx.lang, "双链", "Wiki link"), () => insert("[[ "), <LinkIcon className="size-4" />)}
      {btn(tr(ctx.lang, "标签", "Tag"), () => insert("#"), <Type className="size-4" />)}
      <Separator orientation="vertical" className="mx-0.5 h-6 shrink-0 self-center" />
      {["|", "`", "$", ">", "-", "[[", "]]"].map((symbol) => (
        <Button
          key={symbol}
          type="button"
          variant="ghost"
          size="icon"
          className="mono size-[38px] shrink-0 text-sm transition-transform motion-safe:active:scale-90"
          aria-label={`${tr(ctx.lang, "插入", "Insert")} ${symbol}`}
          onMouseDown={(event) => event.preventDefault()}
          onTouchStart={(event) => event.preventDefault()}
          onClick={() => insert(symbol)}
        >
          {symbol}
        </Button>
      ))}
      <Separator orientation="vertical" className="mx-0.5 h-6 shrink-0 self-center" />
      {btn(tr(ctx.lang, "复制块", "Duplicate block"), () => {
        const block = currentBlock(editor);
        if (block) duplicateBlock(editor, block);
      }, <Copy className="size-4" />)}
      {btn(tr(ctx.lang, "删除块", "Delete block"), () => {
        const block = currentBlock(editor);
        if (block) deleteBlock(editor, block);
      }, <Trash2 className="size-4" />)}
      {btn(tr(ctx.lang, "源码", "Source"), () => {
        window.dispatchEvent(new CustomEvent("mica:toggle-source"));
      }, <FileCode2 className="size-4" />)}
    </div>
  );
}

export { SLASH_ITEMS };
