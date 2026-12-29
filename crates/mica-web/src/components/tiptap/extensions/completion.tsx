import { CommandEmpty, CommandGroup, CommandItem, CommandList, CommandShortcut } from "../../ui/command";
import {
  completionShouldShow,
  completionTrailingSpace,
  matchCompletion,
  type CompletionTrigger,
} from "../completion";
import { SuggestionShell, usePointerSelect } from "../official";
import type { EditorHost, EditorHostRef } from "../host";
import { tr } from "@/lib/i18n";
import { getPrefs } from "@/lib/prefs";
import { useTranslation } from "@/app/preferences";
import { Extension, type Editor } from "@tiptap/core";
import { PluginKey } from "@tiptap/pm/state";
import { ReactRenderer } from "@tiptap/react";
import { Suggestion, exitSuggestion, type SuggestionProps } from "@tiptap/suggestion";
import { forwardRef, useEffect, useImperativeHandle, useState } from "react";

// -------------------------------------------------------------- completion
export type CompletionItem = {
  id: string;
  label: string;
  detail?: string;
  /** Inserted wikilink target; full path when the stem is ambiguous. */
  target?: string;
};

/**
 * Completion must not fire inside code blocks, math, or inline code.
 * Headings only ban the triggers that are literal there: `#` is a
 * heading marker and `/` would convert the heading, but `[[wiki]]` in
 * a heading is a real link and completes normally.
 */
export function completionAllowed(
  editor: Editor,
  pos: number,
  kind: "wiki" | "tag" | "slash" = "wiki",
): boolean {
  const $pos = editor.state.doc.resolve(pos);
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    const name = $pos.node(depth).type.name;
    if (name === "codeBlock" || name === "blockMath" || name === "inlineMath") return false;
    if (name === "heading" && kind !== "wiki") return false;
  }
  if ($pos.marks().some((mark) => mark.type.name === "code")) return false;
  const before = $pos.nodeBefore;
  if (before?.marks.some((mark) => mark.type.name === "code")) return false;
  return true;
}

/**
 * Suggestion matcher with Chinese-aware prefixes (see ./completion).
 * The stock matcher only allows a space before the trigger, so
 * `见[[笔记` and `中文#标签` never fired.
 */
export function completionMatcher(trigger: CompletionTrigger) {
  return ({
    $position,
  }: {
    $position: { pos: number; nodeBefore: { isText: boolean; text?: string } | null };
  }) => {
    const nodeBefore = $position.nodeBefore;
    if (!nodeBefore?.isText || !nodeBefore.text) return null;
    const match = matchCompletion(nodeBefore.text, trigger);
    if (!match) return null;
    return {
      range: { from: $position.pos - (nodeBefore.text.length - match.start), to: $position.pos },
      query: match.query,
      text: match.text,
    };
  };
}

type SuggestionListHandle = { onKeyDown: (event: KeyboardEvent) => boolean };

const SuggestionList = forwardRef<
  SuggestionListHandle,
  {
    items: CompletionItem[];
    command: (item: CompletionItem) => void;
    dismiss: () => void;
  }
>(function SuggestionList({ items, command, dismiss }, ref) {
  const { lang } = useTranslation();
  const [selected, setSelected] = useState(0);
  useEffect(() => setSelected(0), [items]);
  useImperativeHandle(ref, () => ({
    onKeyDown(event) {
      // An empty list must not swallow keys: Enter/Tab/arrows belong to
      // the document when there is nothing to pick.
      if (!items.length) return false;
      if (event.key === "ArrowDown") {
        setSelected((value) => (value + 1) % items.length);
        return true;
      }
      if (event.key === "ArrowUp") {
        setSelected((value) => (value - 1 + items.length) % items.length);
        return true;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        if (items[selected]) command(items[selected]);
        return true;
      }
      return false;
    },
  }));
  const { select, pointerHandlers } = usePointerSelect(command, (item) => item.id);
  return (
    <SuggestionShell
      label={tr(lang, "补全", "Completion")}
      onDismiss={dismiss}
      value={items[selected]?.id ?? ""}
      onValueChange={(value) => {
        const index = items.findIndex((item) => item.id === value);
        if (index >= 0) setSelected(index);
      }}
      className="mica-completion-popover"
    >
      <CommandList className="max-h-[300px]">
        <CommandEmpty>{tr(lang, "没有匹配项", "No matches")}</CommandEmpty>
        <CommandGroup>
          {items.map((item, index) => (
            <CommandItem
              key={item.id}
              value={item.id}
              onMouseEnter={() => setSelected(index)}
              onSelect={() => select(item)}
              {...pointerHandlers(item)}
              onPointerDown={(event) => {
                setSelected(index);
                pointerHandlers(item).onPointerDown(event);
              }}
              className="transition-colors"
            >
              <span className="min-w-0 truncate">{item.label}</span>
              {item.detail && <CommandShortcut className="max-w-40 truncate">{item.detail}</CommandShortcut>}
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </SuggestionShell>
  );
});

function suggestionRender(pluginKey: PluginKey) {
  let renderer: ReactRenderer<SuggestionListHandle> | null = null;
  let unmount: (() => void) | null = null;
  return {
    onStart(props: SuggestionProps<CompletionItem, CompletionItem>) {
      renderer = new ReactRenderer(SuggestionList, {
        props: {
          items: props.items,
          command: props.command,
          dismiss: () => exitSuggestion(props.editor.view, pluginKey),
        },
        editor: props.editor,
      });
      unmount = props.mount?.(renderer.element as HTMLElement) ?? null;
    },
    onUpdate(props: SuggestionProps<CompletionItem, CompletionItem>) {
      renderer?.updateProps({
        items: props.items,
        command: props.command,
        dismiss: () => exitSuggestion(props.editor.view, pluginKey),
      });
    },
    onKeyDown({ event }: { event: KeyboardEvent }) {
      if (event.key === "Escape") return true;
      return renderer?.ref?.onKeyDown(event) ?? false;
    },
    onExit() {
      unmount?.();
      renderer?.destroy();
      renderer = null;
      unmount = null;
    },
  };
}

function noteStem(path: string): string {
  return (path.split("/").pop() ?? path).replace(/\.md$/i, "");
}

function wikiItems({
  host,
  query,
  embed,
}: {
  host: EditorHost;
  query: string;
  embed: boolean;
}): CompletionItem[] {
  const q = query.trim().toLowerCase();
  // Same-stem notes in different folders: the bare stem would resolve to
  // whichever note the resolver finds first, so insert the full path.
  const stemCounts = new Map<string, number>();
  for (const note of host.vault.notes) {
    const stem = noteStem(note.path).toLowerCase();
    stemCounts.set(stem, (stemCounts.get(stem) ?? 0) + 1);
  }
  const notes = host.vault.notes
    // Never suggest the note being edited (self-link / self-embed).
    .filter((note) => note.path !== host.session.notePath)
    .map((note) => ({ note, stem: noteStem(note.path) }))
    .filter(
      ({ note, stem }) =>
        !q ||
        stem.toLowerCase().includes(q) ||
        note.title.toLowerCase().includes(q) ||
        (note.aliases ?? []).some((alias) => alias.toLowerCase().includes(q)),
    )
    .slice(0, 8)
    .map(({ note, stem }) => {
      const ambiguous = (stemCounts.get(stem.toLowerCase()) ?? 0) > 1;
      return {
        id: `note:${note.path}`,
        label: stem,
        detail: ambiguous ? note.path : note.title !== stem ? note.title : note.path,
        target: ambiguous ? note.path.replace(/\.md$/i, "") : stem,
      };
    });
  if (!embed) return notes;
  const files = host.vault.attachments
    .filter((file) => !q || file.path.toLowerCase().includes(q))
    .slice(0, 8)
    .map((file) => ({
      id: `file:${file.path}`,
      label: file.path.split("/").pop() ?? file.path,
      detail: file.path,
      target: file.path,
    }));
  return [...files, ...notes].slice(0, 10);
}

/** Trailing-space decision for a completion range (see ./completion). */
function trailingSpaceFor({
  editor,
  range,
  kind,
}: {
  editor: Editor;
  range: { from: number; to: number };
  kind: "wiki" | "embed" | "tag";
}): boolean {
  const { doc } = editor.state;
  const $from = doc.resolve(range.from);
  const $to = doc.resolve(range.to);
  const beforeText = doc.textBetween($from.start(), range.from, "", "\uFFFC");
  const afterChar =
    range.to < $to.end()
      ? doc.textBetween(range.to, range.to + 1, "", "\uFFFC").charAt(0) || null
      : null;
  return completionTrailingSpace({ kind, beforeText, afterChar });
}

export function makeCompletion(hostRef: EditorHostRef) {
  return Extension.create({
    name: "micaCompletion",
    addProseMirrorPlugins() {
      const editor = this.editor as Editor;
      const enabled = () => getPrefs().wikiComplete;
      const wikiKey = new PluginKey("micaWikiCompletion");
      const embedKey = new PluginKey("micaEmbedCompletion");
      const tagKey = new PluginKey("micaTagCompletion");
      // Typing opens a menu; clicking/arrowing into existing trigger
      // text does not (see completionShouldShow). `editor.state` is
      // still the pre-transaction state here, so it carries the
      // currently open menu, if any.
      const shouldShowFor =
        (pluginKey: PluginKey, kind: "wiki" | "tag" | "slash") =>
        ({
          editor: ed,
          range,
          transaction,
        }: {
          editor: Editor;
          range: { from: number; to: number };
          transaction: { docChanged: boolean };
        }) => {
          if (!enabled() || !completionAllowed(ed, range.from, kind)) return false;
          const prev = pluginKey.getState(ed.state) as
            | { active?: boolean; range?: { from: number } }
            | undefined;
          return completionShouldShow({
            docChanged: transaction.docChanged,
            rangeFrom: range.from,
            activeRangeFrom: prev?.active ? (prev.range?.from ?? null) : null,
          });
        };
      return [
        Suggestion<CompletionItem, CompletionItem>({
          editor,
          char: "[[",
          pluginKey: wikiKey,
          // Portal menu: see SuggestionShell (outside tap = menu tap).
          dismissOnOutsideClick: false,
          allowSpaces: true,
          allowedPrefixes: null,
          findSuggestionMatch: completionMatcher("[["),
          shouldShow: shouldShowFor(wikiKey, "wiki"),
          items: ({ query }) => wikiItems({ host: hostRef.current, query, embed: false }),
          command: ({ editor: ed, range, props }) => {
            const target = props.target ?? props.label;
            const space = trailingSpaceFor({ editor: ed, range, kind: "wiki" });
            ed.chain()
              .focus()
              .deleteRange(range)
              .insertContent([
                { type: "wikiLink", attrs: { target, heading: null, alias: null } },
                ...(space ? [{ type: "text", text: " " }] : []),
              ])
              .run();
          },
          render: () => suggestionRender(wikiKey),
        }),
        Suggestion<CompletionItem, CompletionItem>({
          editor,
          char: "![[",
          pluginKey: embedKey,
          // Portal menu: see SuggestionShell (outside tap = menu tap).
          dismissOnOutsideClick: false,
          allowSpaces: true,
          allowedPrefixes: null,
          findSuggestionMatch: completionMatcher("![["),
          shouldShow: shouldShowFor(embedKey, "wiki"),
          items: ({ query }) => wikiItems({ host: hostRef.current, query, embed: true }),
          command: ({ editor: ed, range, props }) => {
            const target = props.target ?? props.label;
            const space = trailingSpaceFor({ editor: ed, range, kind: "embed" });
            ed.chain()
              .focus()
              .deleteRange(range)
              .insertContent([
                {
                  type: "wikiEmbed",
                  attrs: { target, heading: null, alias: null, caption: "", width: null, height: null },
                },
                ...(space ? [{ type: "text", text: " " }] : []),
              ])
              .run();
          },
          render: () => suggestionRender(embedKey),
        }),
        Suggestion<CompletionItem, CompletionItem>({
          editor,
          char: "#",
          pluginKey: tagKey,
          // Portal menu: see SuggestionShell (outside tap = menu tap).
          dismissOnOutsideClick: false,
          allowSpaces: false,
          allowedPrefixes: null,
          findSuggestionMatch: completionMatcher("#"),
          shouldShow: shouldShowFor(tagKey, "tag"),
          items: ({ query }) => {
            const q = query.trim().toLowerCase();
            const tags = new Set<string>();
            for (const note of hostRef.current.vault.notes) for (const tag of note.tags) tags.add(tag);
            return [...tags]
              .filter((tag) => !q || tag.toLowerCase().includes(q))
              .slice(0, 8)
              .map((tag) => ({ id: `tag:${tag}`, label: `#${tag}` }));
          },
          command: ({ editor: ed, range, props }) => {
            const space = trailingSpaceFor({ editor: ed, range, kind: "tag" });
            ed.chain()
              .focus()
              .deleteRange(range)
              .insertContent(space ? `${props.label} ` : props.label)
              .run();
          },
          render: () => suggestionRender(tagKey),
        }),
      ];
    },
  });
}

/**
 * Empty paragraphs render as nothing, never `&nbsp;`: the block
 * joiner already emits a separator per empty paragraph, so blank
 * lines round-trip as blank lines. The stock `&nbsp;` marker for
 * consecutive empty paragraphs leaked into the file as visible
 * junk (and the guard flags entities), while buying nothing here.
 */
