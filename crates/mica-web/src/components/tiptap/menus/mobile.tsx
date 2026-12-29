// Mobile keyboard toolbar: main / Aa / context / table sub-bars
// and the insert / more / turn-into panels that swap with the
// on-screen keyboard.
import { useEffect, useRef, useState } from "react";
import { type Editor } from "@tiptap/core";
import {
  ArrowDown,
  ArrowUp,
  Bold,
  ClipboardPaste,
  Code,
  Copy,
  CopyPlus,
  Ellipsis,
  FilePlus2,
  Eraser,
  FileCode2,
  Hash,
  Highlighter,
  IndentDecrease,
  IndentIncrease,
  Italic,
  Keyboard,
  Link as LinkIcon,
  List,
  MoveRight,
  ListOrdered,
  ListTodo,
  Plus,
  Quote,
  Redo2,
  Scissors,
  SquarePen,
  Replace,
  Sigma,
  Strikethrough,
  Trash2,
  Type,
  Undo2,
} from "lucide-react";
import { tr } from "@/lib/i18n";
import { useTranslation } from "@/app/preferences";
import { useToast } from "@/lib/toast";
import {
  SLASH_ITEMS,
  slashAllowedInContext,
  slashGroupLabel,
  slashItemTitle,
} from "@/lib/slash";
import { normalizeLinkHref } from "@/lib/linkSafety";
import { cellSelectionInfo, cellSelectionTsv, clearCellSelection } from "../tablesel";
import {
  blockMarkdown,
  canTurnInto,
  canTurnIntoBlocks,
  currentBlock,
  deleteBlock,
  duplicateBlock,
  insertParagraphAfter,
  tableAt,
  turnInto,
} from "../blockops";
import type { EditorHost } from "../host";
import { handleTabFallback } from "../keymap";
import { tagRangeAtSelection } from "../extensions/tagDecoration";
import {
  deleteSelectedBlocks,
  duplicateSelectedBlocks,
  moveSelectedBlocks,
  selectedBlocks,
} from "../selection";
import type { BlockMenuActions } from "./block-menu";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Separator } from "../../ui/separator";
import { TipButton } from "../official";
import { BodyPortal } from "../../ui";
import { panelHeightFor, positionKeyboardBarNow, useKeyboardBar } from "@/lib/keyboardBar";
import {
  MOBILE_TOOLBAR_QUERY,
  mobileBarMode,
  selectionContainsAtom,
  selectionContextKind,
  wikiLinkMatches,
} from "./selection";
import {
  TURN_INTO,
  copyBlocks,
  copyText,
  cutBlocks,
  pasteBlock,
  pasteFromClipboard,
  runTurnIntoBlocks,
  selectOnceRef,
} from "./shared";
import { type SlashEntry, runSlash, slashContextAt } from "./slash";

/** Symbols offered next to the inline-format actions (§13); mirrors
 *  the source-mode symbol bar, trimmed to inline-relevant marks. */
const MOBILE_SYMBOLS = ["|", "`", "$", "-", "[[", "]]", "/", "*", "#", ">"];

type MobilePanel = "insert" | "more" | "turn";

/**
 * Mobile keyboard toolbar. Sub-bars (AFFiNE keyboard-toolbar
 * autoShow): collapsed caret → main block actions; non-collapsed
 * markable selection → Aa format sub-bar (bold/italic/strike/
 * highlight/code/link + turn-into entry, §5.1/§13); code/math/
 * cross-block selection → context tools, no inline format; table
 * cell → row/column actions lead. Collapsing the selection
 * restores the main bar.
 *
 * Panels (insert block / more actions / turn into) swap with the
 * keyboard at the same height: opening a panel hides the keyboard
 * and the panel occupies its measured height (330px before any
 * measurement), so the toolbar row and the page do not jump;
 * closing restores the keyboard and editing focus. Hiding uses
 * `inputMode="none"` on the editor DOM (AFFiNE's pure-web
 * fallback), never blur: blur would unmount this bar, drop the
 * DOM selection handles, and need a refocus that iOS may not turn
 * back into a keyboard; inputMode keeps focus and the ProseMirror
 * selection untouched, and restoring it + view.focus() brings
 * the keyboard back inside the close tap's gesture.
 *
 * Fixed overlay: block layout (edit/read size) never changes.
 * Rendered through a body portal and glued to the visual
 * viewport's bottom edge by useKeyboardBar (see lib/keyboardBar
 * for why bottom-inset math floated above the keyboard on a real
 * Android device); an ancestor enter-transition would otherwise
 * re-anchor the fixed bar to its own box.
 */
export function MobileToolbar({
  editor,
  host,
  actions,
}: {
  editor: Editor;
  host: EditorHost;
  actions: BlockMenuActions;
}) {
  const { lang } = useTranslation();
  const toast = useToast();
  const [focused, setFocused] = useState(false);
  const [, setTick] = useState(0);
  const [linkMode, setLinkMode] = useState(false);
  // Block bar edge fade: which side still has off-screen actions.
  const [scrollEdges, setScrollEdges] = useState({ left: false, right: true });
  const [linkUrl, setLinkUrl] = useState("");
  const [panel, setPanel] = useState<MobilePanel | null>(null);
  // Frozen at open time: the swap height must not drift if a new
  // keyboard measurement lands while the panel is up.
  const [panelHeight, setPanelHeight] = useState(0);
  const linkSelectionRef = useRef<string | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const scrollCaretRef = useRef<() => void>(() => undefined);
  const panelRef = useRef<MobilePanel | null>(null);
  panelRef.current = panel;
  const prevInputModeRef = useRef<string | null>(null);
  const hostRef = useRef(host);
  hostRef.current = host;
  const { keyboardOpen, keyboardHeight } = useKeyboardBar(barRef, {
    swapPanelHeight: panel ? panelHeight : 0,
    onHeightChange: () => scrollCaretRef.current(),
  });

  const hideKeyboard = () => {
    if (editor.isDestroyed) return;
    let dom: HTMLElement;
    try {
      dom = editor.view.dom;
    } catch {
      return;
    }
    if (prevInputModeRef.current === null) {
      prevInputModeRef.current = dom.getAttribute("inputmode") ?? "";
    }
    dom.inputMode = "none";
    // Claim ownership so the tap model's inputmode sync (which
    // clears "none" for text selections) leaves the swap alone.
    dom.dataset.micaKeyboardPanel = "1";
  };
  const restoreKeyboard = (refocus: boolean) => {
    const prev = prevInputModeRef.current;
    if (editor.isDestroyed) {
      prevInputModeRef.current = null;
      return;
    }
    let dom: HTMLElement;
    try {
      dom = editor.view.dom;
    } catch {
      prevInputModeRef.current = null;
      return;
    }
    prevInputModeRef.current = null;
    delete dom.dataset.micaKeyboardPanel;
    if (prev) dom.inputMode = prev;
    else dom.removeAttribute("inputmode");
    // view.focus() always calls dom.focus() and re-syncs the DOM
    // selection from the ProseMirror selection, so the keyboard
    // returns with the selection exactly as it was.
    if (refocus && !editor.isDestroyed) editor.view.focus();
  };
  const openPanel = (kind: MobilePanel) => {
    if (panelRef.current === kind) {
      closePanel(true);
      return;
    }
    setLinkMode(false);
    setLinkUrl("");
    linkSelectionRef.current = null;
    setPanelHeight(panelHeightFor(keyboardHeight));
    setPanel(kind);
    hideKeyboard();
  };
  const closePanel = (refocus: boolean) => {
    if (!panelRef.current) return;
    setPanel(null);
    restoreKeyboard(refocus);
  };
  // Latest closePanel for the editor listeners below (they bind
  // once per editor, not per render).
  const closePanelRef = useRef(closePanel);
  closePanelRef.current = closePanel;

  useEffect(() => {
    const vv = window.visualViewport;
    // Keyboard opening shrinks the visual viewport; the caret can end
    // up under the keyboard/toolbar because the browser only scrolls
    // for its own focus handling, not for our fixed toolbar. Nudge
    // the scroll container just enough to put the caret above the
    // toolbar: on visual-viewport resize (keyboard opening), and on
    // selection/transaction while the keyboard is open (tapping a
    // lower table cell, typing a new line inside one). Never on
    // scroll — that would fight the user's own scrolling. The bar
    // height measured here includes an open panel, so the caret
    // also clears the panel that swapped with the keyboard.
    let raf = 0;
    const scrollCaretIntoView = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        if (!vv || editor.isDestroyed || !editor.isFocused) return;
        if (!window.matchMedia(MOBILE_TOOLBAR_QUERY).matches) return;
        // No keyboard-open gate: with resizes-content the layout
        // viewport shrinks with the keyboard (inset stays ~0), and
        // without a keyboard the bar still covers the screen bottom.
        // The visible-band math below is correct in both modes, and
        // the nudge is a no-op when the caret already clears the bar.
        let coords: { top: number; bottom: number; left: number; right: number };
        try {
          coords = editor.view.coordsAtPos(editor.state.selection.from);
        } catch {
          return;
        }
        // Measure the real bar (link row / panel / safe-area padding
        // make it taller than the single 44px row) instead of
        // assuming 60px.
        const toolbarHeight = barRef.current?.offsetHeight || 57;
        const visibleTop = vv.offsetTop + 8;
        const visibleBottom = vv.offsetTop + vv.height - toolbarHeight - 8;
        // In a table cell the whole cell is the editing surface: a
        // wrapped cell whose caret line clears the toolbar can still
        // have its last line sliced off by it. Expand the target to
        // the cell rect when the cell fits the visible band.
        let targetTop = coords.top;
        let targetBottom = coords.bottom;
        let cell: HTMLElement | null = null;
        try {
          const dom = editor.view.domAtPos(editor.state.selection.from).node;
          const el = dom instanceof HTMLElement ? dom : dom.parentElement;
          cell = el?.closest<HTMLElement>("td, th") ?? null;
        } catch {
          cell = null;
        }
        if (cell) {
          const rect = cell.getBoundingClientRect();
          if (rect.height <= visibleBottom - visibleTop) {
            targetTop = Math.min(targetTop, rect.top);
            targetBottom = Math.max(targetBottom, rect.bottom);
          }
          // A wide table scrolls inside its wrapper: after adding a
          // column (or tapping a partly clipped cell) the caret cell
          // can sit outside the wrapper's visible band horizontally.
          const wrapper = cell.closest<HTMLElement>(".tableWrapper");
          if (wrapper && wrapper.scrollWidth > wrapper.clientWidth) {
            const wrapRect = wrapper.getBoundingClientRect();
            if (rect.right > wrapRect.right - 4) {
              wrapper.scrollLeft += rect.right - wrapRect.right + 4;
            } else if (rect.left < wrapRect.left + 4) {
              wrapper.scrollLeft -= wrapRect.left - rect.left + 4;
            }
          }
        }
        let delta = 0;
        if (targetBottom > visibleBottom) delta = targetBottom - visibleBottom;
        else if (targetTop < visibleTop) delta = targetTop - visibleTop;
        if (Math.abs(delta) < 4) return;
        let scroller: HTMLElement | null = editor.view.dom.parentElement;
        while (scroller && scroller.scrollHeight <= scroller.clientHeight) {
          scroller = scroller.parentElement;
        }
        if (scroller) scroller.scrollTop += delta;
        else window.scrollBy(0, delta);
      });
    };
    scrollCaretRef.current = scrollCaretIntoView;
    // Bar positioning itself is useKeyboardBar's job (resize and
    // scroll); here a resize additionally means the keyboard
    // opened/closed or changed height, so re-check the caret.
    vv?.addEventListener("resize", scrollCaretIntoView);
    const onFocus = () => setFocused(editor.isFocused);
    const onBlur = () => {
      setFocused(false);
      // Focus left for real (tapped outside the editor): the panel
      // must not outlive the editing session, and inputMode must
      // not stay "none" for the next focus.
      closePanelRef.current(false);
    };
    const onTransaction = () => {
      setTick((v) => v + 1);
      scrollCaretIntoView();
    };
    // Tapping back into the text while a panel swapped the
    // keyboard away means "type here": restore the keyboard. The
    // tap itself places the caret; restoring inputMode first lets
    // the same gesture raise the keyboard.
    const onEditorPointerDown = () => {
      if (panelRef.current) closePanelRef.current(true);
    };
    // This toolbar can mount before EditorContent creates the view
    // (editor instance exists, view.dom throws until mount): bind
    // on the mount event in that case instead of crashing the tree.
    let editorDom: HTMLElement | null = null;
    const bindEditorDom = () => {
      if (editorDom) return;
      try {
        editorDom = editor.view.dom;
      } catch {
        return;
      }
      editorDom.addEventListener("pointerdown", onEditorPointerDown);
    };
    bindEditorDom();
    if (!editorDom) editor.on("mount", bindEditorDom);
    editor.on("focus", onFocus);
    editor.on("blur", onBlur);
    editor.on("transaction", onTransaction);
    editor.on("selectionUpdate", scrollCaretIntoView);
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      vv?.removeEventListener("resize", scrollCaretIntoView);
      editor.off("mount", bindEditorDom);
      editorDom?.removeEventListener("pointerdown", onEditorPointerDown);
      editor.off("focus", onFocus);
      editor.off("blur", onBlur);
      editor.off("transaction", onTransaction);
      editor.off("selectionUpdate", scrollCaretIntoView);
      // Never leave inputMode="none" behind on unmount.
      closePanelRef.current(false);
    };
  }, [editor]);
  const { from, to } = editor.state.selection;
  const selectionKey = `${from}:${to}`;
  const inTable = tableAt(editor) !== null;
  const mode = mobileBarMode(editor.state, inTable);
  const showInline = mode === "aa";
  useEffect(() => {
    // Link mode belongs to the selection it was opened for (same
    // rule as the desktop bubble): another selection, an empty
    // selection, or focus leaving both editor and toolbar closes it.
    if (!linkMode) return;
    const inToolbar = Boolean(
      document.activeElement?.closest?.(".mica-mobile-toolbar"),
    );
    if (
      !showInline ||
      (!focused && !inToolbar) ||
      linkSelectionRef.current !== selectionKey
    ) {
      setLinkMode(false);
      setLinkUrl("");
      linkSelectionRef.current = null;
    }
  }, [linkMode, selectionKey, showInline, focused]);
  // The link input takes focus from the editor; keep the bar (and
  // the input) mounted while link mode or a panel is open. With
  // inputMode="none" the editor stays focused through a panel, so
  // `focused` alone would suffice — the panel check is belt and
  // braces against a blur racing the swap.
  // Block-range selection gets its own scrollable bar (AFFiNE
  // mobile): every block action inline, no More panel. Other
  // context selections (code/math/cross-block text) keep the
  // existing context tools and More panel untouched.
  const blockBlocks = mode === "context" ? selectedBlocks(editor) : [];
  const blockSelected = blockBlocks.length >= 1;
  const singleBlock = blockBlocks.length === 1 ? blockBlocks[0] : null;
  useEffect(() => {
    if (blockSelected && panel === "more") closePanelRef.current(true);
  }, [blockSelected, panel]);
  if (!focused && !linkMode && !panel) return null;
  const btn = (
    label: string,
    onClick: () => void,
    icon: React.ReactNode,
    active = false,
    disabled = false,
    key?: string,
    extraClass = "",
  ) => (
    <TipButton
      key={key}
      label={label}
      side="top"
      disabled={disabled}
      aria-pressed={active || undefined}
      className={`size-11 shrink-0 transition-transform motion-safe:active:scale-90 ${active ? "bg-accent text-accent-foreground" : ""} ${extraClass}`}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {icon}
    </TipButton>
  );
  // Table row/column actions carry a text label: no lucide glyph
  // distinguishes add-row from add-column at 16px, and on touch the
  // hover-only row/column handles and 10px add bars (the add-column
  // bar sits off-screen for a wide table, the add-row bar under this
  // toolbar for the last row) are unreachable, so this bar is the
  // only reliable entry point while editing a cell.
  const tableBtn = (
    label: string,
    text: string,
    onClick: () => void,
    disabled = false,
  ) => (
    <TipButton
      label={label}
      side="top"
      disabled={disabled}
      className="h-11 w-auto shrink-0 px-2.5 text-sm transition-transform motion-safe:active:scale-90"
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {text}
    </TipButton>
  );
  const closeLink = (refocus: boolean) => {
    setLinkMode(false);
    setLinkUrl("");
    linkSelectionRef.current = null;
    if (refocus) editor.chain().focus().run();
  };
  const applyLink = () => {
    const href = normalizeLinkHref(linkUrl);
    if (href) {
      editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
      closeLink(false);
    } else if (linkUrl.trim()) {
      toast(tr(lang, "不支持的链接协议", "Unsupported link scheme"), "error");
    } else {
      closeLink(true);
    }
  };
  const hasAtom = showInline && selectionContainsAtom(editor);
  // Whole nested tag the selection touches: touch has no Mod-click,
  // so the Aa bar carries the explicit tag-search open (a plain tap
  // on the tag only places the caret, like desktop).
  const selectedTag = showInline
    ? tagRangeAtSelection(editor.state.doc, from, to)?.tag
    : undefined;
  const inCode = editor.isActive("code");
  const wikiMatches = linkMode ? wikiLinkMatches(host, linkUrl) : [];
  const contextKind = mode === "context" ? selectionContextKind(editor.state) : null;

  const runPanelInsert = (entry: SlashEntry) => {
    // Restore the keyboard first (same gesture), then run the same
    // insertion the slash menu runs. From a non-empty block the
    // insert lands in a fresh paragraph below, exactly like the
    // old "+" → slash flow; inline entries (wiki link/tag/…) stay
    // at the caret.
    closePanel(false);
    const inlineIds = ["wikilink", "attachment", "tag"];
    const isInline = "item" in entry && inlineIds.includes(entry.item.id);
    const block = currentBlock(editor);
    const emptyParagraph =
      block?.node.type.name === "paragraph" && block.node.content.size === 0;
    if (!isInline && block && !emptyParagraph && !inTable) {
      insertParagraphAfter(editor, block);
    }
    const caret = editor.state.selection.from;
    runSlash({ editor, range: { from: caret, to: caret }, entry, hostRef });
    editor.view.focus();
  };
  const insertContext = slashContextAt(editor, from);
  const insertGroups: { id: string; heading: string; entries: SlashEntry[] }[] = [];
  if (panel === "insert") {
    for (const item of SLASH_ITEMS) {
      if (!slashAllowedInContext(item.id, insertContext)) continue;
      let group = insertGroups[insertGroups.length - 1];
      if (!group || group.id !== item.group) {
        group = { id: item.group, heading: slashGroupLabel(item.group, lang), entries: [] };
        insertGroups.push(group);
      }
      group.entries.push({ item });
    }
    const extras: SlashEntry[] = [
      { insert: "toc", zh: "目录 (TOC)", en: "Table of contents" },
      { insert: "toggle", zh: "Toggle 折叠标题", en: "Toggle heading" },
      { insert: "linkCard", zh: "链接卡片", en: "Link card" },
      { insert: "upload", zh: "上传附件", en: "Upload attachment" },
    ];
    for (const entry of extras) {
      if (!("insert" in entry) || !slashAllowedInContext(entry.insert, insertContext)) continue;
      let group = insertGroups.find((g) => g.id === "insert");
      if (!group) {
        group = { id: "insert", heading: slashGroupLabel("insert", lang), entries: [] };
        insertGroups.push(group);
      }
      group.entries.push(entry);
    }
  }
  const panelEntryLabel = (entry: SlashEntry) =>
    "item" in entry ? slashItemTitle(entry.item, lang) : tr(lang, entry.zh, entry.en);
  const panelEntryHint = (entry: SlashEntry) =>
    "item" in entry ? entry.item.md : "";
  const moreActions: { label: string; run: () => void; active?: boolean }[] = [
    { label: tr(lang, "标题", "Heading"), run: () => editor.chain().focus().toggleHeading({ level: 2 }).run(), active: editor.isActive("heading", { level: 2 }) },
    { label: tr(lang, "引用", "Quote"), run: () => editor.chain().focus().toggleBlockquote().run(), active: editor.isActive("blockquote") },
    { label: tr(lang, "无序列表", "Bulleted list"), run: () => editor.chain().focus().toggleBulletList().run(), active: editor.isActive("bulletList") },
    { label: tr(lang, "有序列表", "Numbered list"), run: () => editor.chain().focus().toggleOrderedList().run(), active: editor.isActive("orderedList") },
    { label: tr(lang, "待办", "To-do"), run: () => editor.chain().focus().toggleTaskList().run(), active: editor.isActive("taskList") },
    {
      label: tr(lang, "缩进", "Indent"),
      run: () => {
        const item = editor.isActive("taskItem") ? "taskItem" : "listItem";
        // List sink first; a paragraph indents instead (Tab fallback).
        if (!editor.chain().focus().sinkListItem(item).run()) handleTabFallback(editor, 1);
      },
    },
    {
      label: tr(lang, "取消缩进", "Outdent"),
      run: () => {
        const item = editor.isActive("taskItem") ? "taskItem" : "listItem";
        if (!editor.chain().focus().liftListItem(item).run()) handleTabFallback(editor, -1);
      },
    },
    { label: tr(lang, "撤销", "Undo"), run: () => editor.chain().focus().undo().run() },
    { label: tr(lang, "重做", "Redo"), run: () => editor.chain().focus().redo().run() },
    {
      label: tr(lang, "复制块", "Duplicate block"),
      run: () => {
        const block = currentBlock(editor);
        if (block) duplicateBlock(editor, block);
      },
    },
    {
      label: tr(lang, "删除块", "Delete block"),
      run: () => {
        const block = currentBlock(editor);
        if (block) deleteBlock(editor, block);
      },
    },
    {
      label: tr(lang, "源码", "Source"),
      run: () => host.commands.toggleSource(),
    },
  ];
  const turnBlock = panel === "turn" ? currentBlock(editor) : null;
  // A block-range selection turns as a batch from the same panel.
  const turnBlocks = panel === "turn" ? selectedBlocks(editor) : [];
  const batchTurn = turnBlocks.length > 1;

  return (
    <BodyPortal>
    <div
      ref={(element) => {
        barRef.current = element;
        positionKeyboardBarNow(element, 0);
      }}
      className="mica-mobile-toolbar"
      data-bar-mode={mode}
      data-panel={panel ?? undefined}
      // With the keyboard up (or a panel swapped in for it) the bar
      // covers the home-indicator area, so the safe-area padding
      // would only lift the buttons off the keyboard/panel; keep it
      // for the no-keyboard case. Positioning (transform) is
      // written by useKeyboardBar, not React state.
      style={panel ? { paddingBottom: 0 } : keyboardOpen ? { paddingBottom: 6 } : undefined}
      role="toolbar"
      aria-label={tr(lang, "编辑工具栏", "Editor toolbar")}
      // Pointerdown must not blur the editor: a blur drops the DOM
      // selection (and with it the Aa sub-bar) before the click
      // lands. Cancelling pointerdown keeps focus and selection;
      // the click still fires. The link input is the one element
      // here that needs real focus.
      onPointerDown={(event) => {
        if ((event.target as HTMLElement).closest("input, textarea")) return;
        event.preventDefault();
      }}
    >
      {linkMode && (
        <div className="mica-mobile-link-row">
          <Input
            autoFocus
            ref={selectOnceRef}
            value={linkUrl}
            className="h-11 min-w-0 flex-1 text-base"
            placeholder={tr(lang, "链接 URL 或笔记名", "URL or note name")}
            aria-label={tr(lang, "链接", "Link")}
            onChange={(event) => setLinkUrl(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") applyLink();
              else if (event.key === "Escape") closeLink(true);
              else return;
              // See desktop bubble: Enter must not reach the editor
              // after applyLink refocuses it.
              event.preventDefault();
              event.stopPropagation();
            }}
          />
          <Button
            type="button"
            variant="ghost"
            className="h-11 shrink-0"
            onMouseDown={(event) => event.preventDefault()}
            onClick={applyLink}
          >
            {tr(lang, "确定", "Apply")}
          </Button>
          {editor.isActive("link") && (
            <Button
              type="button"
              variant="ghost"
              className="h-11 shrink-0"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                editor.chain().focus().extendMarkRange("link").unsetLink().run();
                closeLink(false);
              }}
            >
              {tr(lang, "移除链接", "Remove link")}
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            className="h-11 shrink-0"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => closeLink(true)}
          >
            {tr(lang, "取消", "Cancel")}
          </Button>
        </div>
      )}
      {linkMode && wikiMatches.length > 0 && (
        <div className="mica-mobile-link-row overflow-x-auto">
          {wikiMatches.map(({ note, stem, target }) => (
            <Button
              key={note.path}
              type="button"
              variant="ghost"
              className="h-11 shrink-0 text-primary"
              title={note.path}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                const sel = editor.state.selection;
                const label = editor.state.doc.textBetween(sel.from, sel.to);
                editor
                  .chain()
                  .focus()
                  .deleteRange({ from: sel.from, to: sel.to })
                  .insertContent({
                    type: "wikiLink",
                    attrs: { target, heading: null, alias: label && label !== stem ? label : null },
                  })
                  .run();
                closeLink(false);
              }}
            >
              [[{target}]]
            </Button>
          ))}
        </div>
      )}
      <div className="mica-mobile-toolbar-row">
        <div
          className="mica-mobile-toolbar-scroll"
          style={
            blockSelected
              ? {
                  maskImage: `linear-gradient(to right, ${scrollEdges.left ? "transparent, black 24px" : "black"}, ${scrollEdges.right ? "black calc(100% - 24px), transparent" : "black"})`,
                  WebkitMaskImage: `linear-gradient(to right, ${scrollEdges.left ? "transparent, black 24px" : "black"}, ${scrollEdges.right ? "black calc(100% - 24px), transparent" : "black"})`,
                }
              : undefined
          }
          onScroll={(event) => {
            if (!blockSelected) return;
            const el = event.currentTarget;
            const left = el.scrollLeft > 4;
            const right = el.scrollLeft < el.scrollWidth - el.clientWidth - 4;
            setScrollEdges((prev) =>
              prev.left === left && prev.right === right ? prev : { left, right },
            );
          }}
        >
        {inTable && (
          <>
            {tableBtn(
              tr(lang, "在下方插入行", "Insert row below"),
              tr(lang, "加行", "+Row"),
              () => editor.chain().focus().addRowAfter().run(),
              !editor.can().addRowAfter(),
            )}
            {tableBtn(
              tr(lang, "在右侧插入列", "Insert column right"),
              tr(lang, "加列", "+Col"),
              () => editor.chain().focus().addColumnAfter().run(),
              !editor.can().addColumnAfter(),
            )}
            {tableBtn(
              tr(lang, "删除行", "Delete row"),
              tr(lang, "删行", "−Row"),
              () => editor.chain().focus().deleteRow().run(),
              !editor.can().deleteRow(),
            )}
            {tableBtn(
              tr(lang, "删除列", "Delete column"),
              tr(lang, "删列", "−Col"),
              () => editor.chain().focus().deleteColumn().run(),
              !editor.can().deleteColumn(),
            )}
            <Separator orientation="vertical" className="mx-0.5 h-6 shrink-0 self-center" />
          </>
        )}
        {mode === "aa" ? (
          <>
            <span className="mica-mobile-aa-chip" aria-hidden="true">Aa</span>
            {btn(
              tr(lang, "转换为", "Turn into"),
              () => openPanel("turn"),
              <Replace className="size-4" />,
              panel === "turn",
            )}
            {!inCode &&
              btn(tr(lang, "加粗", "Bold"), () => editor.chain().focus().toggleBold().run(), <Bold className="size-4" />, editor.isActive("bold"), hasAtom)}
            {!inCode &&
              btn(tr(lang, "斜体", "Italic"), () => editor.chain().focus().toggleItalic().run(), <Italic className="size-4" />, editor.isActive("italic"), hasAtom)}
            {!inCode &&
              btn(tr(lang, "删除线", "Strikethrough"), () => editor.chain().focus().toggleStrike().run(), <Strikethrough className="size-4" />, editor.isActive("strike"), hasAtom)}
            {!inCode &&
              btn(tr(lang, "高亮", "Highlight"), () => editor.chain().focus().toggleHighlight().run(), <Highlighter className="size-4" />, editor.isActive("highlight"), hasAtom)}
            {btn(tr(lang, "行内代码", "Inline code"), () => editor.chain().focus().toggleCode().run(), <Code className="size-4" />, inCode, hasAtom)}
            {!inCode &&
              btn(
                tr(lang, "链接", "Link"),
                () => {
                  linkSelectionRef.current = selectionKey;
                  setLinkUrl(String(editor.getAttributes("link").href ?? ""));
                  setLinkMode(true);
                },
                <LinkIcon className="size-4" />,
                editor.isActive("link") || linkMode,
                hasAtom,
              )}
            {selectedTag &&
              btn(
                tr(lang, `打开标签搜索 #${selectedTag}`, `Open tag search #${selectedTag}`),
                () => host.ui.openTag(selectedTag),
                <Hash className="size-4" />,
              )}
            <Separator orientation="vertical" className="mx-0.5 h-6 shrink-0 self-center" />
            {MOBILE_SYMBOLS.map((symbol) =>
              btn(
                tr(lang, `插入 ${symbol}`, `Insert ${symbol}`),
                () => editor.chain().focus().insertContent(symbol).run(),
                <span className="mono text-sm">{symbol}</span>,
                false,
                false,
                symbol,
              ),
            )}
            {!inCode && (
              <>
                <Separator orientation="vertical" className="mx-0.5 h-6 shrink-0 self-center" />
                {btn(
                  tr(lang, "行内公式", "Inline math"),
                  () => {
                    const sel = editor.state.selection;
                    const latex = editor.state.doc.textBetween(sel.from, sel.to) || "x^2";
                    editor
                      .chain()
                      .focus()
                      .deleteRange({ from: sel.from, to: sel.to })
                      .insertContent({ type: "inlineMath", attrs: { latex } })
                      .run();
                  },
                  <Sigma className="size-4" />,
                  false,
                  hasAtom,
                )}
                {btn(
                  tr(lang, "清除格式", "Clear format"),
                  () => editor.chain().focus().unsetAllMarks().run(),
                  <Eraser className="size-4" />,
                  false,
                  hasAtom,
                )}
              </>
            )}
          </>
        ) : mode === "context" && blockSelected ? (
          // Block-range selection: one horizontally scrollable row
          // with every block action inline and no More panel entry
          // (edge fade hints at the scroll). Order mirrors the
          // desktop icon toolbar, then the desktop More overflow
          // items follow inline; Delete sits last, pulled apart by
          // a separator. Kind submenus (table/code/image/list)
          // stay on the long-press sheet. Turn into still opens
          // the turn panel.
          <>
            <span className="mica-mobile-aa-chip" aria-hidden="true">
              {blockBlocks.length > 1
                ? tr(lang, `${blockBlocks.length} 块`, `${blockBlocks.length}`)
                : tr(lang, "块", "Blk")}
            </span>
            {btn(tr(lang, "转换为", "Turn into"), () => openPanel("turn"), <Replace className="size-4" />, panel === "turn")}
            <Separator orientation="vertical" className="mx-0.5 h-6 shrink-0 self-center" />
            {btn(
              blockBlocks.length > 1
                ? tr(lang, `复制 ${blockBlocks.length} 个块`, `Copy ${blockBlocks.length} blocks`)
                : tr(lang, "复制", "Copy"),
              () => copyBlocks(editor, blockBlocks),
              <Copy className="size-4" />,
            )}
            {btn(tr(lang, "复制块", "Duplicate"), () => duplicateSelectedBlocks(editor), <CopyPlus className="size-4" />)}
            {btn(tr(lang, "上移块", "Move up"), () => moveSelectedBlocks(editor, -1), <ArrowUp className="size-4" />)}
            {btn(tr(lang, "下移块", "Move down"), () => moveSelectedBlocks(editor, 1), <ArrowDown className="size-4" />)}
            {singleBlock &&
              btn(tr(lang, "在下方插入块", "Insert block below"), () => insertParagraphAfter(editor, singleBlock), <Plus className="size-4" />)}
            {singleBlock &&
              btn(tr(lang, "源码编辑此块", "Edit block source"), () => actions.onSourceEdit(singleBlock), <SquarePen className="size-4" />)}
            {btn(
              blockBlocks.length > 1
                ? tr(lang, `剪切 ${blockBlocks.length} 个块`, `Cut ${blockBlocks.length} blocks`)
                : tr(lang, "剪切", "Cut"),
              () => cutBlocks(editor, blockBlocks),
              <Scissors className="size-4" />,
            )}
            {singleBlock &&
              btn(tr(lang, "粘贴", "Paste"), () => pasteBlock(editor, host), <ClipboardPaste className="size-4" />)}
            {singleBlock &&
              btn(tr(lang, "复制为 Markdown", "Copy as Markdown"), () => void copyText(blockMarkdown(editor, singleBlock)), <FileCode2 className="size-4" />)}
            {singleBlock &&
              btn(tr(lang, "转换为页面", "Turn into page"), () => actions.onConvertToPage(singleBlock), <FilePlus2 className="size-4" />)}
            {singleBlock &&
              btn(tr(lang, "移动到…", "Move to…"), () => actions.onMoveTo(singleBlock), <MoveRight className="size-4" />)}
            <Separator orientation="vertical" className="mx-2 h-6 shrink-0 self-center" />
            {btn(
              blockBlocks.length > 1
                ? tr(lang, "删除选中块", "Delete selected blocks")
                : tr(lang, "删除", "Delete"),
              () => deleteSelectedBlocks(editor),
              <Trash2 className="size-4" />,
              false,
              false,
              undefined,
              "text-destructive hover:text-destructive",
            )}
          </>
        ) : mode === "context" ? (
          // Code/math/cross-block selection: no inline format here
          // (§5.1), show the context's own tools instead of falling
          // back to the main bar's block transforms.
          <>
            <span className="mica-mobile-aa-chip" aria-hidden="true">
              {contextKind === "code"
                ? tr(lang, "代码", "Code")
                : contextKind === "math"
                  ? tr(lang, "公式", "Math")
                  : tr(lang, "选区", "Sel")}
            </span>
            {contextKind === "code" &&
              MOBILE_SYMBOLS.map((symbol) =>
                btn(
                  tr(lang, `插入 ${symbol}`, `Insert ${symbol}`),
                  () => editor.chain().focus().insertContent(symbol).run(),
                  <span className="mono text-sm">{symbol}</span>,
                  false,
                  false,
                  symbol,
                ),
              )}
            {contextKind === "code" && (
              <Separator orientation="vertical" className="mx-0.5 h-6 shrink-0 self-center" />
            )}
            {btn(tr(lang, "撤销", "Undo"), () => editor.chain().focus().undo().run(), <Undo2 className="size-4" />)}
            {btn(tr(lang, "重做", "Redo"), () => editor.chain().focus().redo().run(), <Redo2 className="size-4" />)}
            <Separator orientation="vertical" className="mx-0.5 h-6 shrink-0 self-center" />
            {btn(tr(lang, "复制块", "Duplicate block"), () => {
              const block = currentBlock(editor);
              if (block) duplicateBlock(editor, block);
            }, <Copy className="size-4" />)}
            {btn(tr(lang, "删除块", "Delete block"), () => {
              const block = currentBlock(editor);
              if (block) deleteBlock(editor, block);
            }, <Trash2 className="size-4" />)}
            {selectedBlocks(editor).length > 1 &&
              btn(
                tr(lang, "转换为", "Turn into"),
                () => openPanel("turn"),
                <Replace className="size-4" />,
                panel === "turn",
              )}
            {btn(tr(lang, "更多操作", "More actions"), () => openPanel("more"), <Ellipsis className="size-4" />, panel === "more")}
          </>
        ) : mode === "table" ? (
          // Block actions do not apply inside a cell (heading/quote/
          // list transforms are invalid there, duplicate/delete act
          // on the whole table); the table actions above plus
          // undo/redo/source are the cell-context bar. A cell
          // rectangle additionally gets TSV copy/cut/paste: touch has
          // no keyboard shortcut and no native handles for it.
          <>
            {cellSelectionInfo(editor.state) && (
              <>
                {tableBtn(tr(lang, "复制选中单元格", "Copy selected cells"), tr(lang, "复制", "Copy"), () => {
                  const tsv = cellSelectionTsv(editor);
                  if (tsv !== null) void copyText(tsv);
                })}
                {tableBtn(tr(lang, "剪切选中单元格", "Cut selected cells"), tr(lang, "剪切", "Cut"), () => {
                  const tsv = cellSelectionTsv(editor);
                  if (tsv === null) return;
                  const { from, to } = editor.state.selection;
                  void (async () => {
                    if (!(await copyText(tsv))) return;
                    const now = editor.state.selection;
                    if (now.from === from && now.to === to && cellSelectionTsv(editor) === tsv) {
                      clearCellSelection(editor);
                    }
                  })();
                })}
                {tableBtn(tr(lang, "粘贴到选中单元格", "Paste into selected cells"), tr(lang, "粘贴", "Paste"), () =>
                  pasteFromClipboard({
                    editor,
                    host,
                    messages: {
                      readBlocked: ["无法读取剪贴板", "Clipboard read blocked"],
                      selectionMoved: [
                        "选区已变化，粘贴已取消",
                        "Selection changed; paste cancelled",
                      ],
                    },
                  }),
                )}
                <Separator orientation="vertical" className="mx-0.5 h-6 shrink-0 self-center" />
              </>
            )}
            {btn(tr(lang, "撤销", "Undo"), () => editor.chain().focus().undo().run(), <Undo2 className="size-4" />)}
            {btn(tr(lang, "重做", "Redo"), () => editor.chain().focus().redo().run(), <Redo2 className="size-4" />)}
            <Separator orientation="vertical" className="mx-0.5 h-6 shrink-0 self-center" />
            {btn(tr(lang, "源码", "Source"), () => {
              host.commands.toggleSource();
            }, <FileCode2 className="size-4" />)}
          </>
        ) : (
          <>
            {btn(tr(lang, "插入块", "Insert block"), () => openPanel("insert"), <Plus className="size-4" />, panel === "insert")}
            <Separator orientation="vertical" className="mx-0.5 h-6 shrink-0 self-center" />
            {btn(tr(lang, "标题", "Heading"), () => editor.chain().focus().toggleHeading({ level: 2 }).run(), <Type className="size-4" />, editor.isActive("heading", { level: 2 }))}
            {btn(tr(lang, "引用", "Quote"), () => editor.chain().focus().toggleBlockquote().run(), <Quote className="size-4" />, editor.isActive("blockquote"))}
            {btn(tr(lang, "无序列表", "Bulleted list"), () => editor.chain().focus().toggleBulletList().run(), <List className="size-4" />, editor.isActive("bulletList"))}
            {btn(tr(lang, "有序列表", "Numbered list"), () => editor.chain().focus().toggleOrderedList().run(), <ListOrdered className="size-4" />, editor.isActive("orderedList"))}
            {btn(tr(lang, "待办", "To-do"), () => editor.chain().focus().toggleTaskList().run(), <ListTodo className="size-4" />, editor.isActive("taskList"))}
            {btn(tr(lang, "缩进", "Indent"), () => {
              const item = editor.isActive("taskItem") ? "taskItem" : "listItem";
              if (!editor.chain().focus().sinkListItem(item).run()) handleTabFallback(editor, 1);
            }, <IndentIncrease className="size-4" />)}
            {btn(tr(lang, "取消缩进", "Outdent"), () => {
              const item = editor.isActive("taskItem") ? "taskItem" : "listItem";
              if (!editor.chain().focus().liftListItem(item).run()) handleTabFallback(editor, -1);
            }, <IndentDecrease className="size-4" />)}
            {btn(tr(lang, "撤销", "Undo"), () => editor.chain().focus().undo().run(), <Undo2 className="size-4" />)}
            {btn(tr(lang, "重做", "Redo"), () => editor.chain().focus().redo().run(), <Redo2 className="size-4" />)}
            <Separator orientation="vertical" className="mx-0.5 h-6 shrink-0 self-center" />
            {btn(tr(lang, "复制块", "Duplicate block"), () => {
              const block = currentBlock(editor);
              if (block) duplicateBlock(editor, block);
            }, <Copy className="size-4" />)}
            {btn(tr(lang, "删除块", "Delete block"), () => {
              const block = currentBlock(editor);
              if (block) deleteBlock(editor, block);
            }, <Trash2 className="size-4" />)}
            {btn(tr(lang, "源码", "Source"), () => {
              host.commands.toggleSource();
            }, <FileCode2 className="size-4" />)}
            {btn(tr(lang, "更多操作", "More actions"), () => openPanel("more"), <Ellipsis className="size-4" />, panel === "more")}
          </>
        )}
        </div>
        {/* Fixed at the row's right end (AFFiNE's keyboard toggle):
            panel open → back to the keyboard; otherwise swap the
            keyboard away for the more-actions panel. */}
        {btn(
          panel
            ? tr(lang, "显示键盘", "Show keyboard")
            : tr(lang, "收起键盘", "Hide keyboard"),
          () => {
            if (panel) closePanel(true);
            // Block bar has no More panel: the toggle only
            // dismisses the keyboard (blur), never opens More.
            else if (blockSelected) editor.view.dom.blur();
            else openPanel("more");
          },
          <Keyboard className="size-4" />,
          Boolean(panel),
        )}
      </div>
      {panel && (
        <div
          className="mica-mobile-panel"
          data-panel-kind={panel}
          style={{ height: panelHeight, marginTop: 4 }}
          role="group"
          aria-label={
            panel === "insert"
              ? tr(lang, "插入块", "Insert block")
              : panel === "turn"
                ? tr(lang, "转换为", "Turn into")
                : tr(lang, "更多操作", "More actions")
          }
        >
          {panel === "insert" &&
            insertGroups.map((group) => (
              <div key={group.id} className="mica-mobile-panel-group">
                <div className="mica-mobile-panel-heading">{group.heading}</div>
                <div className="mica-mobile-panel-grid">
                  {group.entries.map((entry) => (
                    <button
                      key={panelEntryLabel(entry)}
                      type="button"
                      className="mica-mobile-panel-item"
                      onClick={() => runPanelInsert(entry)}
                    >
                      <span>{panelEntryLabel(entry)}</span>
                      {panelEntryHint(entry) && (
                        <span className="mica-mobile-panel-hint mono">{panelEntryHint(entry)}</span>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          {panel === "more" && (
            <div className="mica-mobile-panel-grid">
              {moreActions.map((action) => (
                <button
                  key={action.label}
                  type="button"
                  className={`mica-mobile-panel-item${action.active ? " is-active" : ""}`}
                  aria-pressed={action.active || undefined}
                  onClick={() => {
                    closePanel(false);
                    action.run();
                    editor.view.focus();
                  }}
                >
                  <span>{action.label}</span>
                </button>
              ))}
            </div>
          )}
          {panel === "turn" && (
            <div className="mica-mobile-panel-grid">
              {TURN_INTO.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className="mica-mobile-panel-item"
                  disabled={
                    batchTurn
                      ? !canTurnIntoBlocks(editor.schema, turnBlocks, entry.id)
                      : !turnBlock || !canTurnInto(editor.schema, turnBlock.node, entry.id)
                  }
                  onClick={() => {
                    const blocks = selectedBlocks(editor);
                    const block = currentBlock(editor);
                    closePanel(false);
                    if (blocks.length > 1) runTurnIntoBlocks({ editor, blocks: blocks, id: entry.id });
                    else if (block) turnInto(editor, block, entry.id);
                    editor.view.focus();
                  }}
                >
                  <entry.icon className="size-4" /><span>{tr(lang, entry.zh, entry.en)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
    </BodyPortal>
  );
}
