// Selection bubble menu and the shared selection-range rules
// (§5.1) that the mobile keyboard toolbar also applies.
import { useEffect, useRef, useState } from "react";
import { type Editor } from "@tiptap/core";
import { NodeSelection, type EditorState } from "@tiptap/pm/state";
import { isNodeRangeSelection } from "@tiptap/extension-node-range";
import { useEditorState } from "@tiptap/react";
import {
  Bold,
  Code,
  Eraser,
  Hash,
  Highlighter,
  Italic,
  Link as LinkIcon,
  Sigma,
  Strikethrough,
  Unlink,
} from "lucide-react";
import { tr } from "@/lib/i18n";
import { useTranslation } from "@/app/preferences";
import { useToast } from "@/lib/toast";
import { normalizeLinkHref } from "@/lib/linkSafety";
import { cellSelectionInfo } from "../elements/table/model";
import { tagRangeAtSelection } from "../elements/tag/schema";
import { tableAt } from "../blockops";
import type { EditorHost } from "../host";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Separator } from "../../ui/separator";
import { ToggleGroup, ToggleGroupItem } from "../../ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../ui/tooltip";
import { MotionIn, TipButton } from "../official";
import { selectOnceRef } from "./shared";
import { elementAtSelection } from "../element-framework/registry";

/**
 * True when the selection contains an inline atom that cannot carry
 * marks (wiki link/embed, image, inline math). Applying bold/link/etc.
 * across one serialises to a wrapper the atom drops (`**[[Note]]**`),
 * so those actions are disabled while such a selection is active.
 */
export function selectionContainsAtom(editor: Editor): boolean {
  const { from, to } = editor.state.selection;
  const { doc } = editor.state;
  if (from === to) return false;
  let found = false;
  doc.nodesBetween(from, to, (node) => {
    if (found) return false;
    if (["wikiLink", "wikiEmbed", "image", "inlineMath"].includes(node.type.name)) {
      found = true;
      return false;
    }
    return true;
  });
  return found;
}

/**
 * Replication doc §5.1: only where inline marks can land. Shared by
 * the desktop bubble menu and the mobile keyboard toolbar (which
 * carries the same actions on phones, §13), so both apply the same
 * range rules: no code block / math, no cross-block, no node
 * (atom) selection.
 */
export function selectionAllowsInlineFormat(state: EditorState): boolean {
  const { selection, doc } = state;
  if (selection.empty) return false;
  if (selection instanceof NodeSelection) return false;
  const $from = doc.resolve(selection.from);
  const $to = doc.resolve(selection.to);
  for (const $pos of [$from, $to]) {
    for (let depth = $pos.depth; depth > 0; depth -= 1) {
      const name = $pos.node(depth).type.name;
      if (name === "codeBlock" || name === "inlineMath" || name === "blockMath") {
        return false;
      }
    }
  }
  // Cross-block selections get no inline menu (block selection handles them).
  if ($from.parent !== $to.parent) return false;
  if (!$from.parent.isTextblock) return false;
  return true;
}

/**
 * True while a text (or table-cell) selection is live: the block
 * handle (+/grip) must hide, or it floats over the selection bubble
 * menu and swallows its clicks. Block-range and node selections
 * keep the handle — their toolbars are block-level and the grip is
 * how the selection is toggled. Collapsing the selection restores it.
 */
export function selectionHidesBlockHandle(state: EditorState): boolean {
  const { selection } = state;
  if (selection.empty) return false;
  if (selection instanceof NodeSelection) return false;
  if (isNodeRangeSelection(selection)) return false;
  return true;
}

export type MobileBarMode = "main" | "aa" | "context" | "table";
export type SelectionContextKind = "code" | "math" | "blocks" | null;

/**
 * Why a non-collapsed selection cannot carry inline marks, for the
 * mobile bar's context tools: code/math selections get their own
 * tools instead of the Aa format sub-bar (same §5.1 range rules as
 * selectionAllowsInlineFormat); anything else non-collapsed is a
 * cross-block / node selection.
 */
export function selectionContextKind(state: EditorState): SelectionContextKind {
  const { selection, doc } = state;
  if (selection.empty) return null;
  if (selection instanceof NodeSelection) {
    const name = selection.node.type.name;
    if (name === "codeBlock") return "code";
    if (name === "blockMath" || name === "inlineMath") return "math";
    return "blocks";
  }
  for (const pos of [selection.from, selection.to]) {
    const $pos = doc.resolve(pos);
    for (let depth = $pos.depth; depth > 0; depth -= 1) {
      const name = $pos.node(depth).type.name;
      if (name === "codeBlock") return "code";
      if (name === "inlineMath" || name === "blockMath") return "math";
    }
  }
  return "blocks";
}

/**
 * Which sub-bar the mobile keyboard toolbar shows (AFFiNE
 * keyboard-toolbar autoShow): a non-collapsed selection that can
 * carry marks switches to the Aa format sub-bar, collapsing the
 * selection restores the main bar; code/math/cross-block
 * selections show context tools, never inline format. A table
 * cell with a collapsed caret keeps the table bar; a markable
 * selection inside a cell is Aa (table actions still lead it).
 */
export function mobileBarMode(state: EditorState, inTable: boolean): MobileBarMode {
  if (selectionAllowsInlineFormat(state)) return "aa";
  // A cell rectangle is table editing, not a cross-block selection:
  // the context bar's duplicate/delete would act on the whole table.
  if (cellSelectionInfo(state)) return "table";
  if (!state.selection.empty) return "context";
  return inTable ? "table" : "main";
}

/** Phones in either orientation: portrait by width, landscape by
 *  short height + coarse pointer (a landscape phone is wider than
 *  the 767px breakpoint but still edits with an on-screen keyboard;
 *  a short desktop window has a fine pointer and keeps the bubble).
 *  Must match the .mica-mobile-toolbar media query in tiptap.css. */
export const MOBILE_TOOLBAR_QUERY =
  "(max-width: 767px), (max-height: 500px) and (pointer: coarse)";

export function selectionMenuShouldShow(editor: Editor): boolean {
  // On phones the selection actions live in the bottom MobileToolbar
  // (replication doc §13); showing the bubble too would duplicate
  // the toolbar over the text.
  if (
    typeof window !== "undefined" &&
    window.matchMedia?.(MOBILE_TOOLBAR_QUERY).matches
  ) {
    return false;
  }
  // Focus inside the toolbar's own link input still counts: the editor
  // blurs when the input takes focus, but the menu must stay open.
  const inToolbar =
    typeof document !== "undefined" &&
    Boolean(document.activeElement?.closest?.(".mica-sel-toolbar"));
  if (!editor.isFocused && !inToolbar) return false;
  // A selection covering exactly one element (#tag/link/wikilink)
  // belongs to the element toolbar (element-framework/overlay).
  if (elementAtSelection(editor.state)) return false;
  return selectionAllowsInlineFormat(editor.state);
}

/** Wiki-link matches for a link-editor query (shared desktop/mobile). */
export function wikiLinkMatches(host: EditorHost, query: string) {
  const stemCounts = new Map<string, number>();
  for (const note of host.vault.notes) {
    const stem = (note.path.split("/").pop() ?? "").replace(/\.md$/i, "").toLowerCase();
    stemCounts.set(stem, (stemCounts.get(stem) ?? 0) + 1);
  }
  return host.vault.notes
    .filter((note) => {
      const stem = (note.path.split("/").pop() ?? "").replace(/\.md$/i, "");
      return !query || stem.toLowerCase().includes(query.toLowerCase()) || note.title.toLowerCase().includes(query.toLowerCase());
    })
    .slice(0, 5)
    .map((note) => {
      const stem = (note.path.split("/").pop() ?? "").replace(/\.md$/i, "");
      const ambiguous = (stemCounts.get(stem.toLowerCase()) ?? 0) > 1;
      // Same-stem notes need the full path as target, not the stem.
      return { note, stem, target: ambiguous ? note.path.replace(/\.md$/i, "") : stem };
    });
}

export function SelectionToolbar({ editor, host }: { editor: Editor; host: EditorHost }) {
  const { lang } = useTranslation();
  const toast = useToast();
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
      hasAtom: selectionContainsAtom(ed),
      // Whole nested tag the selection touches, for the tag-search
      // button (plain click places the caret; this is the explicit
      // open, like the link hover toolbar's Open).
      tag: tagRangeAtSelection(ed.state.doc, ed.state.selection.from, ed.state.selection.to)?.tag ?? "",
      tableCell: (() => { const t = tableAt(ed); return t ? `${t.row}:${t.col}` : ""; })(),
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
  // Nudge away from the table handles: in the first row the bubble
  // would cover the column handle, in the first column the row one.
  const [tableRow, tableCol] = (state?.tableCell ?? "").split(":").map(Number);
  const toolbarShift =
    state?.tableCell
      ? `translate(${tableCol === 0 ? 16 : 0}px, ${tableRow === 0 ? -16 : 0}px)`
      : undefined;
  const hasAtom = state?.hasAtom ?? false;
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
          disabled={hasAtom}
          aria-label={label}
          className="size-8 min-w-8 px-0 transition-transform motion-safe:active:scale-90"
          onMouseDown={(event) => event.preventDefault()}
          onClick={onClick}
        >
          {icon}
        </ToggleGroupItem>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={6}>
        {hasAtom
          ? tr(lang, "选区含双链/图片等，格式无法保留", "Selection contains a link/image; formatting would be lost")
          : label}
      </TooltipContent>
    </Tooltip>
  );
  const active = [
    state?.bold && "bold",
    state?.italic && "italic",
    state?.strike && "strike",
    state?.highlight && "highlight",
    inCode && "code",
    state?.link && "link",
  ].filter(Boolean) as string[];

  if (linkMode) {
    const wikiMatches = wikiLinkMatches(host, linkUrl);
    return (
      <MotionIn>
        <div className="mica-sel-toolbar" role="toolbar" style={{ transform: toolbarShift }}>
          <Input
            autoFocus
            ref={selectOnceRef}
            value={linkUrl}
            className="h-8 w-52"
            placeholder={tr(lang, "链接 URL 或笔记名", "URL or note name")}
            aria-label={tr(lang, "链接", "Link")}
            onChange={(event) => setLinkUrl(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                const href = normalizeLinkHref(linkUrl);
                if (href) {
                  editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
                  setLinkMode(false);
                } else if (linkUrl.trim()) {
                  // Dangerous/unsupported scheme (javascript:, data:,
                  // ...): keep the input open, write nothing.
                  toast(
                    tr(lang, "不支持的链接协议", "Unsupported link scheme"),
                    "error",
                  );
                } else {
                  setLinkMode(false);
                  editor.chain().focus().run();
                }
              } else if (event.key === "Escape") {
                // Refocus: unmounting the input otherwise drops
                // focus on <body> and the selection is stranded.
                setLinkMode(false);
                editor.chain().focus().run();
              }
              // preventDefault matters: applying refocuses the editor
              // synchronously, so an unprevented Enter would then
              // split the paragraph and delete the linked selection.
              event.preventDefault();
              event.stopPropagation();
            }}
          />
          {state?.link && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="transition-transform motion-safe:active:scale-95"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                editor.chain().focus().extendMarkRange("link").unsetLink().run();
                setLinkMode(false);
              }}
            >
              {tr(lang, "移除链接", "Remove link")}
            </Button>
          )}
          {wikiMatches.length > 0 && <Separator orientation="vertical" className="h-5" />}
          {wikiMatches.map(({ note, stem, target }) => (
            <Button
              key={note.path}
              type="button"
              variant="ghost"
              size="xs"
              className="text-primary transition-transform motion-safe:active:scale-95"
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
                    attrs: { target, alias: label && label !== stem ? label : null },
                  })
                  .run();
                setLinkMode(false);
              }}
            >
              [[{target}]]
            </Button>
          ))}
        </div>
      </MotionIn>
    );
  }
  return (
    <MotionIn>
      <div className="mica-sel-toolbar" role="toolbar" style={{ transform: toolbarShift }} aria-label={tr(lang, "行内格式", "Inline format")}>
        <ToggleGroup
          type="multiple"
          value={active}
          onValueChange={() => undefined}
          spacing={2}
          aria-label={tr(lang, "行内格式", "Inline format")}
        >
          {!inCode && toggle("bold", tr(lang, "加粗", "Bold"), () => editor.chain().focus().toggleBold().run(), <Bold className="size-4" />)}
          {!inCode && toggle("italic", tr(lang, "斜体", "Italic"), () => editor.chain().focus().toggleItalic().run(), <Italic className="size-4" />)}
          {!inCode && toggle("strike", tr(lang, "删除线", "Strikethrough"), () => editor.chain().focus().toggleStrike().run(), <Strikethrough className="size-4" />)}
          {!inCode && toggle("highlight", tr(lang, "高亮", "Highlight"), () => editor.chain().focus().toggleHighlight().run(), <Highlighter className="size-4" />)}
          {toggle("code", tr(lang, "行内代码", "Inline code"), () => editor.chain().focus().toggleCode().run(), <Code className="size-4" />)}
          {!inCode && toggle("link", tr(lang, "链接 (Cmd/Ctrl+K)", "Link (Cmd/Ctrl+K)"), () => {
            linkSelectionRef.current = selectionKey;
            setLinkUrl(state?.linkHref ?? "");
            setLinkMode(true);
          }, <LinkIcon className="size-4" />)}
        </ToggleGroup>
        {!inCode && (
          <>
            <Separator orientation="vertical" className="h-5" />
            {state?.tag && (
              <TipButton
                label={tr(lang, `打开标签搜索 #${state.tag}`, `Open tag search #${state.tag}`)}
                className="size-8 transition-transform motion-safe:active:scale-90"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => host.ui.openTag(state.tag)}
              >
                <Hash className="size-4" />
              </TipButton>
            )}
            {state?.link && (
              <TipButton
                label={tr(lang, "移除链接", "Remove link")}
                className="size-8 transition-transform motion-safe:active:scale-90"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => editor.chain().focus().extendMarkRange("link").unsetLink().run()}
              >
                <Unlink className="size-4" />
              </TipButton>
            )}
            <TipButton
              disabled={hasAtom}
              label={tr(lang, "行内公式", "Inline math")}
              className="size-8 transition-transform motion-safe:active:scale-90"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                const { from, to } = editor.state.selection;
                const latex = editor.state.doc.textBetween(from, to) || "x^2";
                editor.chain().focus().deleteRange({ from, to })
                  .insertContent({ type: "inlineMath", attrs: { latex } }).run();
              }}
            >
              <Sigma className="size-4" />
            </TipButton>
            <TipButton
              disabled={hasAtom}
              label={tr(lang, "清除格式", "Clear format")}
              className="size-8 transition-transform motion-safe:active:scale-90"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => editor.chain().focus().unsetAllMarks().run()}
            >
              <Eraser className="size-4" />
            </TipButton>
          </>
        )}
      </div>
    </MotionIn>
  );
}
