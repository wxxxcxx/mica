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
import {
  slashExtraSpecs,
  slashSpecById,
  turnIntoEntries,
} from "../element-framework/registry";
import type { ElementContext } from "../element-framework/definition";

export type SlashEntry =
  | { item: SlashItemDef }
  | { action: "duplicate" | "delete"; zh: string; en: string }
  | { turn: TurnIntoId; zh: string; en: string }
  | { insert: string; group: SlashItemDef["group"]; zh: string; en: string }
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
    // TOC / toggle / link card / file / upload: the element's
    // slash insert dispatches the transaction (upload keeps the
    // range as an anchor until the files land).
    const spec = slashSpecById(entry.insert);
    if (spec) {
      const ctx: ElementContext = {
        editor,
        host,
        hostRef,
        blocks: [],
        range,
        surface: "slash",
      };
      spec.insert(ctx);
    } else chain.run();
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
  const spec = slashSpecById(entry.item.id);
  if (spec) {
    const ctx: ElementContext = {
      editor,
      host,
      hostRef,
      blocks: [],
      range,
      surface: "slash",
    };
    spec.insert(ctx);
  } else chain.run();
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
    return entry.group;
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
            for (const spec of slashExtraSpecs()) {
              if (allowed(spec.id) && match(...(spec.matchWords ?? []))) {
                items.push({
                  insert: spec.id,
                  group: spec.group,
                  zh: spec.label.zh,
                  en: spec.label.en,
                });
              }
            }
            if (allowed("turn") && q && match("turn", "转换为", "convert")) {
              for (const entry of turnIntoEntries()) {
                items.push({ turn: entry.id, zh: `转换为${entry.label.zh}`, en: `Turn into ${entry.label.en}` });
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
