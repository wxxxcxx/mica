// UI layer for the Tiptap editor (batch 3): block menu (shared by drag
// handle, right-click and mobile long-press), selection bubble menu, slash
// menu, table row/column handles, mobile keyboard toolbar. Menus are the
// official shadcn DropdownMenu/ContextMenu/Dialog already vendored in
// components/ui; every floating tool is an overlay and never changes
// block layout (size-stability hard constraint).
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import { Extension } from "@tiptap/core";
import { PluginKey } from "@tiptap/pm/state";
import { Suggestion, type SuggestionProps } from "@tiptap/suggestion";
import { ReactRenderer, useEditorState } from "@tiptap/react";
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
import { completionAllowed, type EditorCtx } from "./extensions";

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

/** Resolves true only when the text actually reached the clipboard. */
async function copyText(text: string, ctx: EditorCtx): Promise<boolean> {
  if (!navigator.clipboard?.writeText) {
    ctx.onToast(tr(ctx.lang, "无法访问剪贴板，请用快捷键", "Clipboard unavailable; use the shortcut"), "error");
    return false;
  }
  try {
    await navigator.clipboard.writeText(text);
    ctx.onToast(tr(ctx.lang, "已复制", "Copied"), "success");
    return true;
  } catch {
    ctx.onToast(tr(ctx.lang, "无法访问剪贴板，请用快捷键", "Clipboard unavailable; use the shortcut"), "error");
    return false;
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
          // Cut must not delete before the copy is known to have
          // succeeded — a blocked clipboard would lose the content.
          void (async () => {
            if (selectedText !== null) {
              const { from, to } = selection;
              if (!(await copyText(selectedText, ctx))) return;
              const now = editor.state.selection;
              if (
                now.from === from &&
                now.to === to &&
                editor.state.doc.textBetween(from, to, "\n") === selectedText
              ) {
                editor.chain().focus().deleteSelection().run();
              }
            } else if (await copyText(blockMarkdown(editor, block), ctx)) {
              // deleteBlock revalidates the captured pos internally.
              deleteBlock(editor, block);
            }
          })();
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
          if (!navigator.clipboard?.readText) {
            ctx.onToast(
              tr(ctx.lang, "无法读取剪贴板，请用 Cmd/Ctrl+V", "Clipboard read blocked; use Cmd/Ctrl+V"),
              "error",
            );
            return;
          }
          void navigator.clipboard
            .readText()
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
  // Focus inside the toolbar's own link input still counts: the editor
  // blurs when the input takes focus, but the menu must stay open.
  const inToolbar =
    typeof document !== "undefined" &&
    Boolean(document.activeElement?.closest?.(".mica-sel-toolbar"));
  if (!editor.isFocused && !inToolbar) return false;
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
  const linkSelectionRef = useRef<string | null>(null);
  // Subscribe to editor state so active marks / selection / focus are
  // never stale render-time reads.
  const state = useEditorState({
    editor,
    selector: ({ editor: ed }) => ({
      focused: ed.isFocused,
      from: ed.state.selection.from,
      to: ed.state.selection.to,
      empty: ed.state.selection.empty,
      code: ed.isActive("code"),
      bold: ed.isActive("bold"),
      italic: ed.isActive("italic"),
      strike: ed.isActive("strike"),
      highlight: ed.isActive("highlight"),
      link: ed.isActive("link"),
      linkHref: String(ed.getAttributes("link").href ?? ""),
    }),
  });
  const selectionKey = state ? `${state.from}:${state.to}` : "";
  useEffect(() => {
    // Link mode belongs to the selection it was opened for: any other
    // selection, an empty selection, or losing focus closes it instead
    // of applying the URL to whatever is selected now.
    if (!linkMode) return;
    const inToolbar = Boolean(document.activeElement?.closest?.(".mica-sel-toolbar"));
    if (
      !state ||
      state.empty ||
      (!state.focused && !inToolbar) ||
      linkSelectionRef.current !== selectionKey
    ) {
      setLinkMode(false);
      setLinkUrl("");
      linkSelectionRef.current = null;
    }
  }, [linkMode, selectionKey, state]);
  const inCode = state?.code ?? false;
  const btn = (
    label: string,
    active: boolean,
    onClick: () => void,
    icon: React.ReactNode,
  ) => (
    <button
      type="button"
      className={active ? "mica-sel-btn active" : "mica-sel-btn"}
      title={label}
      aria-label={label}
      aria-pressed={active}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {icon}
    </button>
  );
  if (linkMode) {
    const stemCounts = new Map<string, number>();
    for (const note of ctx.allNotes) {
      const stem = (note.path.split("/").pop() ?? "").replace(/\.md$/i, "").toLowerCase();
      stemCounts.set(stem, (stemCounts.get(stem) ?? 0) + 1);
    }
    const wikiMatches = ctx.allNotes
      .filter((note) => {
        const stem = (note.path.split("/").pop() ?? "").replace(/\.md$/i, "");
        return !linkUrl || stem.toLowerCase().includes(linkUrl.toLowerCase()) || note.title.toLowerCase().includes(linkUrl.toLowerCase());
      })
      .slice(0, 5)
      .map((note) => {
        const stem = (note.path.split("/").pop() ?? "").replace(/\.md$/i, "");
        const ambiguous = (stemCounts.get(stem.toLowerCase()) ?? 0) > 1;
        // Same-stem notes need the full path as target, not the stem.
        return { note, stem, target: ambiguous ? note.path.replace(/\.md$/i, "") : stem };
      });
    return (
      <div className="mica-sel-toolbar" role="toolbar">
        <input
          autoFocus
          value={linkUrl}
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
        {wikiMatches.map(({ note, stem, target }) => (
          <button
            key={note.path}
            type="button"
            className="mica-sel-wiki"
            title={note.path}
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
                  attrs: { target, heading: null, alias: label && label !== stem ? label : null },
                })
                .run();
              setLinkMode(false);
            }}
          >
            [[{target}]]
          </button>
        ))}
      </div>
    );
  }
  return (
    <div className="mica-sel-toolbar" role="toolbar" aria-label={tr(ctx.lang, "行内格式", "Inline format")}>
      {!inCode && (
        <>
          {btn(tr(ctx.lang, "加粗", "Bold"), state?.bold ?? false, () => editor.chain().focus().toggleBold().run(), <Bold className="size-4" />)}
          {btn(tr(ctx.lang, "斜体", "Italic"), state?.italic ?? false, () => editor.chain().focus().toggleItalic().run(), <Italic className="size-4" />)}
          {btn(tr(ctx.lang, "删除线", "Strikethrough"), state?.strike ?? false, () => editor.chain().focus().toggleStrike().run(), <Strikethrough className="size-4" />)}
          {btn(tr(ctx.lang, "高亮", "Highlight"), state?.highlight ?? false, () => editor.chain().focus().toggleHighlight().run(), <Highlighter className="size-4" />)}
        </>
      )}
      {btn(tr(ctx.lang, "行内代码", "Inline code"), inCode, () => editor.chain().focus().toggleCode().run(), <Code className="size-4" />)}
      {!inCode && (
        <>
          {btn(tr(ctx.lang, "链接", "Link"), state?.link ?? false, () => {
            linkSelectionRef.current = selectionKey;
            setLinkUrl(state?.linkHref ?? "");
            setLinkMode(true);
          }, <LinkIcon className="size-4" />)}
          {btn(tr(ctx.lang, "行内公式", "Inline math"), false, () => {
            const { from, to } = editor.state.selection;
            const latex = editor.state.doc.textBetween(from, to) || "x^2";
            editor.chain().focus().deleteRange({ from, to })
              .insertContent({ type: "inlineMath", attrs: { latex } }).run();
          }, <Sigma className="size-4" />)}
          {btn(tr(ctx.lang, "清除格式", "Clear format"), false, () => editor.chain().focus().unsetAllMarks().run(), <Eraser className="size-4" />)}
        </>
      )}
    </div>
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
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => setSelected(0), [items]);
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>("[data-active='true']");
    el?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  useImperativeHandle(ref, () => ({
    onKeyDown(event) {
      if (!items.length) return false;
      if (event.key === "ArrowDown") { setSelected((v) => (v + 1) % items.length); return true; }
      if (event.key === "ArrowUp") { setSelected((v) => (v - 1 + items.length) % items.length); return true; }
      if ((event.key === "Enter" || event.key === "Tab") && items[selected]) { command(items[selected]); return true; }
      return false;
    },
  }));
  if (!items.length) return null;
  let lastGroup = "";
  return (
    <div className="mica-suggestion mica-slash" role="listbox" ref={listRef}>
      {items.map((entry, index) => {
        const group = "item" in entry ? entry.item.group : "action";
        const header = group !== lastGroup ? (
          <div className="mica-slash-group" key={`g-${group}`}>
            {group === "action" ? tr(lang, "动作", "Actions") : slashGroupLabel(group as SlashItemDef["group"], lang)}
          </div>
        ) : null;
        lastGroup = group;
        const label = "item" in entry ? slashItemTitle(entry.item, lang) : tr(lang, entry.zh, entry.en);
        const desc = "item" in entry ? slashItemDesc(entry.item, lang) : "";
        const md = "item" in entry ? entry.item.md : "";
        return (
          <div key={"item" in entry ? entry.item.id : entry.action}>
            {header}
            <button
              type="button"
              role="option"
              aria-selected={index === selected}
              data-active={index === selected || undefined}
              className={index === selected ? "mica-suggestion-item active" : "mica-suggestion-item"}
              onMouseEnter={() => setSelected(index)}
              onMouseDown={(event) => { event.preventDefault(); command(entry); }}
            >
              <span className="mica-slash-main">
                <span>{label}</span>
                {desc && <span className="mica-slash-desc">{desc}</span>}
              </span>
              {md && <span className="mica-suggestion-detail mono">{md}</span>}
            </button>
          </div>
        );
      })}
    </div>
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
          shouldShow: ({ editor: ed, range }) => completionAllowed(ed, range.from),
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
    editor.on("focus", onFocus);
    editor.on("blur", onBlur);
    return () => {
      vv?.removeEventListener("resize", update);
      vv?.removeEventListener("scroll", update);
      editor.off("focus", onFocus);
      editor.off("blur", onBlur);
    };
  }, [editor]);
  if (!focused) return null;
  const btn = (label: string, onClick: () => void, icon: React.ReactNode) => (
    <button
      type="button"
      aria-label={label}
      title={label}
      onMouseDown={(event) => event.preventDefault()}
      onTouchStart={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {icon}
    </button>
  );
  const insert = (text: string) => editor.chain().focus().insertContent(text).run();
  return (
    <div className="mica-mobile-toolbar" style={{ bottom }} role="toolbar" aria-label={tr(ctx.lang, "编辑工具栏", "Editor toolbar")}>
      {btn(tr(ctx.lang, "插入块", "Insert block"), () => insert("/"), <Plus className="size-4" />)}
      {btn(tr(ctx.lang, "加粗", "Bold"), () => editor.chain().focus().toggleBold().run(), <Bold className="size-4" />)}
      {btn(tr(ctx.lang, "斜体", "Italic"), () => editor.chain().focus().toggleItalic().run(), <Italic className="size-4" />)}
      {btn(tr(ctx.lang, "行内代码", "Code"), () => editor.chain().focus().toggleCode().run(), <Code className="size-4" />)}
      {btn(tr(ctx.lang, "待办", "To-do"), () => editor.chain().focus().toggleTaskList().run(), <ListTodo className="size-4" />)}
      {btn(tr(ctx.lang, "双链", "Wiki link"), () => insert("[[ "), <LinkIcon className="size-4" />)}
      {btn(tr(ctx.lang, "标签", "Tag"), () => insert("#"), <Type className="size-4" />)}
      {["|", "`", "$", ">", "-", "[[", "]]"].map((symbol) => (
        <button
          key={symbol}
          type="button"
          className="mono"
          aria-label={`${tr(ctx.lang, "插入", "Insert")} ${symbol}`}
          onMouseDown={(event) => event.preventDefault()}
          onTouchStart={(event) => event.preventDefault()}
          onClick={() => insert(symbol)}
        >
          {symbol}
        </button>
      ))}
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
