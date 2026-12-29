// Slash menu: suggestion extension, entry list and insertion
// actions (also driven by the mobile insert panel).
import { forwardRef, useEffect, useImperativeHandle, useState } from "react";
import { type Editor, Extension } from "@tiptap/core";
import { PluginKey } from "@tiptap/pm/state";
import { Suggestion, exitSuggestion, type SuggestionProps } from "@tiptap/suggestion";
import { ReactRenderer } from "@tiptap/react";
import { tr, trCurrent } from "@/lib/i18n";
import { getLang } from "@/lib/prefs";
import { showToast } from "@/lib/toast";
import { useTranslation } from "@/app/preferences";
import {
  filterSlashItems,
  slashAllowedInContext,
  slashGroupLabel,
  slashItemDesc,
  slashItemTitle,
  type SlashContext,
  type SlashItemDef,
} from "@/lib/slash";
import { splitFrontmatter } from "@/lib/markdown";
import { scanGuard } from "../guard";
import { currentBlock, deleteBlock, duplicateBlock, turnInto, type TurnIntoId } from "../blockops";
import { completionAllowed } from "../extensions";
import { completionShouldShow } from "../completion";
import type { EditorHostRef } from "../host";
import {
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "../../ui/command";
import { SuggestionShell, usePointerSelect } from "../official";
import { TURN_INTO } from "./shared";

export type SlashEntry =
  | { item: SlashItemDef }
  | { action: "duplicate" | "delete"; zh: string; en: string }
  | { turn: TurnIntoId; zh: string; en: string }
  | { insert: "toc" | "toggle" | "linkCard" | "file" | "upload"; zh: string; en: string }
  | { template: string; zh: string; en: string };

/** Innermost structural context at a position, for slash filtering. */
export function slashContextAt(editor: Editor, pos: number): SlashContext {
  const $pos = editor.state.doc.resolve(pos);
  let context: SlashContext = "top";
  for (let depth = 1; depth <= $pos.depth; depth += 1) {
    const name = $pos.node(depth).type.name;
    if (name === "tableCell" || name === "tableHeader") return "cell";
    if (name === "listItem" || name === "taskItem") context = "list";
    else if (name === "callout" && context === "top") context = "callout";
    else if (name === "blockquote" && context === "top") context = "quote";
  }
  return context;
}

function slashEntryId(entry: SlashEntry): string {
  if ("item" in entry) return entry.item.id;
  if ("turn" in entry) return "turn";
  if ("template" in entry) return "template";
  if ("action" in entry) return "action";
  return entry.insert;
}

/**
 * Slash-menu upload entry: pick files, upload them, and embed the
 * stored paths at the slash range. The range is mapped through
 * every transaction while the upload is in flight (typing meanwhile
 * must not move the landing spot into another block), and a note
 * switch aborts the insert instead of embedding into the new note.
 * Cancelling the picker leaves the slash text untouched.
 */
function runSlashUpload(
  editor: Editor,
  range: { from: number; to: number },
  hostRef: EditorHostRef,
) {
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = true;
  input.setAttribute(
    "aria-label",
    trCurrent("上传附件", "Upload attachment"),
  );
  input.onchange = () => {
    const files = [...(input.files ?? [])];
    if (files.length === 0) return;
    const notePath = hostRef.current.session.notePath;
    let anchor = { ...range };
    const mapAnchor = ({ transaction }: { transaction: import("@tiptap/pm/state").Transaction }) => {
      anchor = {
        from: transaction.mapping.map(anchor.from),
        to: transaction.mapping.map(anchor.to),
      };
    };
    editor.on("transaction", mapAnchor);
    void hostRef.current.vault
      .uploadFiles(files)
      .then((paths) => {
        if (paths.length === 0) return;
        if (editor.isDestroyed || hostRef.current.session.notePath !== notePath) {
          showToast(
            trCurrent(
              "已切换笔记，上传的文件未插入（可在附件中查看）",
              "Note changed; uploaded file was not inserted (see Attachments)",
            ),
            "error",
          );
          return;
        }
        const content = paths.map((path) => ({
          type: "wikiEmbed",
          attrs: { target: path, heading: null, alias: null, caption: "", width: null, height: null },
        }));
        editor
          .chain()
          .focus()
          .deleteRange(anchor)
          .insertContent(content)
          .run();
      })
      .catch((err: unknown) =>
        showToast(
          err instanceof Error ? err.message : "Upload failed",
          "error",
        ),
      )
      .finally(() => editor.off("transaction", mapAnchor));
  };
  input.click();
}

export function runSlash({
  editor,
  range,
  entry,
  hostRef,
}: {
  editor: Editor;
  range: { from: number; to: number };
  entry: SlashEntry;
  hostRef: EditorHostRef;
}) {
  const host = hostRef.current;
  // Defence in depth: items are filtered by context, but a stale menu
  // must never insert a block the drop context cannot hold.
  if (!slashAllowedInContext(slashEntryId(entry), slashContextAt(editor, range.from))) {
    showToast(
      trCurrent("此处不能插入该块", "That block cannot be inserted here"),
      "error",
    );
    return;
  }
  const chain = editor.chain().focus().deleteRange(range);
  if ("turn" in entry) {
    chain.run();
    const block = currentBlock(editor);
    if (block) turnInto(editor, block, entry.turn);
    return;
  }
  if ("insert" in entry) {
    if (entry.insert === "toc") chain.insertContent({ type: "tocBlock" }).run();
    else if (entry.insert === "toggle") {
      // A Toggle heading folds the blocks below it (view state only;
      // the file keeps a plain heading + blocks). Guarantee at least
      // one child block so the fold triangle exists immediately, then
      // put the cursor back on the title for editing. The heading
      // starts empty: a prefilled "Toggle 标题" landed in the file
      // whenever the user clicked away without typing.
      chain.setHeading({ level: 2 }).run();
      const heading = currentBlock(editor);
      if (heading) {
        const after = heading.pos + heading.node.nodeSize;
        const next = editor.state.doc.nodeAt(after);
        const nextIsPeerHeading =
          next?.type.name === "heading" && Number(next.attrs.level ?? 1) <= 2;
        if (!next || nextIsPeerHeading) {
          editor.view.dispatch(
            editor.state.tr.insert(after, editor.schema.nodes.paragraph.create()),
          );
        }
        editor.chain().focus().setTextSelection(heading.pos + 1).run();
      }
    }
    else if (entry.insert === "linkCard") {
      // Empty URL: the card opens in edit mode and serialises to
      // nothing until a real URL is entered, instead of writing a
      // placeholder example.com link into the note.
      chain.insertContent({ type: "linkCard", attrs: { url: "", title: "", bare: true } }).run();
    }
    else if (entry.insert === "upload") {
      runSlashUpload(editor, range, hostRef);
    }    else chain.insertContent("![[").run();
    return;
  }
  if ("template" in entry) {
    // The load is async: keep the slash text in place until it lands,
    // then re-verify the note, the caret, and the slash range itself
    // before inserting. Frontmatter (YAML/TOML/JSON) is stripped with
    // the shared splitter, and guard constructs block the insert
    // instead of being mangled by the block editor.
    const notePath = host.session.notePath;
    const expectedText = editor.state.doc.textBetween(range.from, range.to);
    void host.vault.loadTemplateContent(entry.template).then((content) => {
      const nowHost = hostRef.current;
      if (content === null) {
        showToast(trCurrent("模板读取失败", "Template failed to load"), "error");
        return;
      }
      const selection = editor.state.selection;
      const rangeIntact =
        !editor.isDestroyed &&
        range.to <= editor.state.doc.content.size &&
        editor.state.doc.textBetween(range.from, range.to) === expectedText &&
        selection.from >= range.from &&
        selection.to <= range.to;
      if (nowHost.session.notePath !== notePath || !rangeIntact) {
        showToast(
          trCurrent("光标已移动，模板未插入", "Cursor moved; template not inserted"),
          "error",
        );
        return;
      }
      const split = splitFrontmatter(content);
      const body = split.body.trim();
      const guardHits = split.malformed
        ? [{ zh: "无法解析的 Frontmatter", en: "unparseable frontmatter" }]
        : scanGuard(body);
      if (guardHits.length > 0) {
        showToast(
          trCurrent(
            `模板含块编辑会损坏的构造（${guardHits.map((hit) => hit.zh).join("、")}），未插入`,
            `Template contains constructs block editing would corrupt (${guardHits.map((hit) => hit.en).join(", ")}); not inserted`,
          ),
          "error",
        );
        return;
      }
      if (!body) {
        showToast(trCurrent("模板为空，未插入", "Template is empty; not inserted"), "info");
        return;
      }
      editor
        .chain()
        .focus()
        .deleteRange(range)
        .insertContent(body, { contentType: "markdown" })
        .run();
    });
    return;
  }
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
    case "h4": chain.setHeading({ level: 4 }).run(); break;
    case "h5": chain.setHeading({ level: 5 }).run(); break;
    case "h6": chain.setHeading({ level: 6 }).run(); break;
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
    case "wikilink": chain.insertContent("[[").run(); break;
    case "attachment": chain.insertContent("![[").run(); break;
    case "tag": chain.insertContent("#").run(); break;
    default: chain.run();
  }
  void host;
}

const SlashList = forwardRef<
  { onKeyDown: (event: KeyboardEvent) => boolean },
  {
    items: SlashEntry[];
    command: (entry: SlashEntry) => void;
    dismiss: () => void;
  }
>(function SlashList({ items, command, dismiss }, ref) {
  const { lang } = useTranslation();
  const [selected, setSelected] = useState(0);
  useEffect(() => setSelected(0), [items]);
  useImperativeHandle(ref, () => ({
    onKeyDown(event) {
      if (!items.length) return false;
      if (event.key === "ArrowDown") { setSelected((v) => (v + 1) % items.length); return true; }
      if (event.key === "ArrowUp") { setSelected((v) => (v - 1 + items.length) % items.length); return true; }
      if ((event.key === "Enter" || event.key === "Tab") && items[selected]) { command(items[selected]); return true; }
      return false;
    },
  }));
  const keyOf = (entry: SlashEntry) =>
    "item" in entry
      ? entry.item.id
      : "turn" in entry
        ? `turn-${entry.turn}`
        : "template" in entry
          ? `tpl-${entry.template}`
          : "insert" in entry
            ? `ins-${entry.insert}`
            : `action-${entry.action}`;
  const { select, pointerHandlers } = usePointerSelect(command, keyOf);
  // Render in the ranked order, repeating a heading when the group
  // changes: bucketing by group moved lower-ranked basic items above
  // the selected best match ("/tab" highlighted Table but showed
  // Quote first).
  const groups: { id: string; heading: string; entries: { entry: SlashEntry; index: number }[] }[] = [];
  const groupOf = (entry: SlashEntry): SlashItemDef["group"] => {
    if ("item" in entry) return entry.item.group;
    if ("turn" in entry || "action" in entry) return "basic";
    if ("template" in entry) return "insert";
    return entry.insert === "toc" || entry.insert === "toggle" ? "extended" : "insert";
  };
  items.forEach((entry, index) => {
    const group = groupOf(entry);
    let bucket = groups[groups.length - 1]?.id === group ? groups[groups.length - 1] : undefined;
    if (!bucket) {
      bucket = { id: group, heading: slashGroupLabel(group, lang), entries: [] };
      groups.push(bucket);
    }
    bucket.entries.push({ entry, index });
  });
  return (
    <SuggestionShell
      label={tr(lang, "插入块", "Insert block")}
      onDismiss={dismiss}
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
          <CommandGroup key={`${group.id}-${group.entries[0]?.index ?? 0}`} heading={group.heading}>
            {group.entries.map(({ entry, index }) => {
              const label = "item" in entry ? slashItemTitle(entry.item, lang) : tr(lang, entry.zh, entry.en);
              const desc = "item" in entry ? slashItemDesc(entry.item, lang) : "";
              const md =
                "item" in entry
                  ? entry.item.md
                  : "turn" in entry
                    ? "/turn"
                    : "insert" in entry && entry.insert === "toc"
                      ? "[[toc]]"
                      : "";
              return (
                <CommandItem
                  key={keyOf(entry)}
                  value={keyOf(entry)}
                  onMouseEnter={() => setSelected(index)}
                  onSelect={() => select(entry)}
                  {...pointerHandlers(entry)}
                  onPointerDown={(event) => {
                    setSelected(index);
                    pointerHandlers(entry).onPointerDown(event);
                  }}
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

export function makeSlash(hostRef: EditorHostRef) {
  return Extension.create({
    name: "micaSlash",
    addProseMirrorPlugins() {
      const editor = this.editor as Editor;
      let renderer: ReactRenderer<{ onKeyDown: (event: KeyboardEvent) => boolean }> | null = null;
      let unmount: (() => void) | null = null;
      const slashKey = new PluginKey("micaSlash");
      return [
        Suggestion<SlashEntry, SlashEntry>({
          editor,
          char: "/",
          pluginKey: slashKey,
          // The menu is a Radix portal outside the mounted anchor
          // element, so the plugin's outside check would dismiss on
          // a tap on the menu itself; SuggestionShell dismisses
          // against the real popover element instead.
          dismissOnOutsideClick: false,
          startOfLine: true,
          allowSpaces: false,
          // Typing opens the menu; clicking into an existing
          // "/word" does not (see completionShouldShow).
          shouldShow: ({ editor: ed, range, transaction }) => {
            if (!completionAllowed(ed, range.from, "slash")) return false;
            const prev = slashKey.getState(ed.state) as
              | { active?: boolean; range?: { from: number } }
              | undefined;
            return completionShouldShow({
              docChanged: transaction.docChanged,
              rangeFrom: range.from,
              activeRangeFrom: prev?.active ? (prev.range?.from ?? null) : null,
            });
          },
          items: ({ query, editor: ed }) => {
            const host = hostRef.current;
            const context = slashContextAt(ed, ed.state.selection.from);
            const allowed = (id: string) => slashAllowedInContext(id, context);
            const items: SlashEntry[] = filterSlashItems(query, getLang())
              .filter((item) => allowed(item.id))
              .map((item) => ({ item }));
            const q = query.toLowerCase();
            const match = (...words: string[]) => !q || words.some((w) => w.toLowerCase().includes(q) || q.includes(w.toLowerCase()));
            if (allowed("action") && match("duplicate", "复制")) items.push({ action: "duplicate", zh: "复制当前块", en: "Duplicate block" });
            if (allowed("action") && match("delete", "删除")) items.push({ action: "delete", zh: "删除当前块", en: "Delete block" });
            if (allowed("toc") && match("toc", "目录", "table of contents")) items.push({ insert: "toc", zh: "目录 (TOC)", en: "Table of contents" });
            if (allowed("toggle") && match("toggle", "折叠")) items.push({ insert: "toggle", zh: "Toggle 折叠标题", en: "Toggle heading" });
            if (allowed("linkCard") && match("link", "链接卡片", "bookmark", "书签")) items.push({ insert: "linkCard", zh: "链接卡片", en: "Link card" });
            if (allowed("file") && match("file", "文件")) items.push({ insert: "file", zh: "文件块", en: "File block" });
            if (allowed("upload") && match("upload", "上传", "attachment", "附件", "image", "图片")) items.push({ insert: "upload", zh: "上传附件", en: "Upload attachment" });
            if (allowed("turn") && q && match("turn", "转换为", "convert")) {
              for (const entry of TURN_INTO) {
                items.push({ turn: entry.id, zh: `转换为${entry.zh}`, en: `Turn into ${entry.en}` });
              }
            }
            for (const tpl of host.vault.templates) {
              if (allowed("template") && q && match("template", "模板", tpl.name)) {
                items.push({ template: tpl.name, zh: `插入模板：${tpl.name}`, en: `Insert template: ${tpl.name}` });
              }
            }
            return items;
          },
          command: ({ editor: ed, range, props }) =>
            runSlash({ editor: ed, range, entry: props, hostRef }),
          render: () => ({
            onStart(props: SuggestionProps<SlashEntry, SlashEntry>) {
              renderer = new ReactRenderer(SlashList, {
                props: {
                  items: props.items,
                  command: props.command,
                  dismiss: () => exitSuggestion(props.editor.view, slashKey),
                },
                editor: props.editor,
              });
              unmount = props.mount?.(renderer.element as HTMLElement) ?? null;
            },
            onUpdate(props: SuggestionProps<SlashEntry, SlashEntry>) {
              renderer?.updateProps({
                items: props.items,
                command: props.command,
                dismiss: () => exitSuggestion(props.editor.view, slashKey),
              });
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
