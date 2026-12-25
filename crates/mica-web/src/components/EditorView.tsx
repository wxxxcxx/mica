import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Bold,
  CheckSquare,
  ChevronRight,
  Code,
  Copy,
  FileCode2,
  Heading2,
  Italic,
  Link,
  Save,
  Table2,
  Trash2,
  Type,
  X,
} from "lucide-react";
import { apiClient, ApiError, encodePath } from "@/lib/api";
import type { AttachmentInfo, NoteDetail, NoteSummary } from "@/lib/types";
import type { Lang } from "@/lib/i18n";
import { tr } from "@/lib/i18n";
import type { Prefs } from "@/lib/prefs";
import { matchesShortcut } from "@/lib/prefs";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { IconButton, Modal } from "./ui";
import { SlashMenu, type SlashMenuPosition } from "./SlashMenu";
import { CalloutBlock, MathBlock, MermaidBlock } from "./ExtensionBlocks";
import {
  SLASH_ITEMS,
  filterSlashItems,
  slashSkeleton,
  type SlashItemDef,
} from "@/lib/slash";
import {
  isTaskLine,
  joinBlocks,
  renderInline,
  splitBlocks,
  stripFrontmatter,
  taskCountBefore,
} from "@/lib/markdown";
import type { SaveState } from "./Topbar";

type SelectionMenu = { x: number; y: number; target: "source" | "block" };
type WikiCompletion = {
  start: number;
  end: number;
  query: string;
  embed: boolean;
  tagMode: boolean;
  x: number;
  y: number;
  target: "source" | "block" | "new";
};

type SlashState = {
  anchor: "new" | "block";
  blockIndex: number;
  query: string;
  selected: number;
};

type FocusRequest = {
  target: "block" | "new";
  start: number;
  end: number;
  completion?: "wiki" | "embed";
};

type DropIndicator = { index: number; position: "before" | "after" };
type TouchStart = {
  index: number;
  startX: number;
  startY: number;
  pointerId: number;
  wasSelected: boolean;
  moved: boolean;
};
type TouchDragState = {
  fromIndex: number;
  pointerId: number;
  lastX: number;
  lastY: number;
};

const BLOCK_CONVERT_TYPES: { id: string; zh: string; en: string }[] = [
  { id: "p", zh: "段落", en: "Paragraph" },
  { id: "h1", zh: "标题 1", en: "Heading 1" },
  { id: "h2", zh: "标题 2", en: "Heading 2" },
  { id: "h3", zh: "标题 3", en: "Heading 3" },
  { id: "ul", zh: "无序列表", en: "Bulleted list" },
  { id: "ol", zh: "有序列表", en: "Numbered list" },
  { id: "todo", zh: "任务", en: "To-do" },
  { id: "quote", zh: "引用", en: "Quote" },
  { id: "callout", zh: "Callout", en: "Callout" },
];

export function EditorView({
  lang,
  prefs,
  note,
  allNotes,
  attachments,
  onSaved,
  onOpenNote,
  onWiki,
  onOpenTag,
  onToast,
  onReload,
  onOpenHistory,
  onSaveStateChange,
}: {
  lang: Lang;
  prefs: Prefs;
  note: NoteDetail;
  allNotes: NoteSummary[];
  attachments: AttachmentInfo[];
  onSaved: (updated: NoteDetail) => void;
  onOpenNote: (path: string) => void;
  onWiki: (target: string, embed: boolean) => void;
  onOpenTag: (tag: string) => void;
  onToast: (text: string, tone?: "info" | "error" | "success") => void;
  onReload: () => void;
  onOpenHistory: () => void;
  onSaveStateChange: (state: SaveState) => void;
}) {
  const originalBody = useMemo(() => stripFrontmatter(note.content), [note.content]);
  const [title, setTitle] = useState(note.title);
  const [icon, setIcon] = useState(note.icon ?? "");
  const [cover, setCover] = useState(note.cover ?? "");
  const [tags, setTags] = useState<string[]>(note.tags);
  const [aliases, setAliases] = useState<string[]>(note.aliases ?? []);
  const [tagInput, setTagInput] = useState("");
  const [aliasInput, setAliasInput] = useState("");
  const [body, setBody] = useState(originalBody);
  const [sourceMode, setSourceMode] = useState(false);
  const [editingBlock, setEditingBlock] = useState<number | null>(null);
  const [draftBlock, setDraftBlock] = useState("");
  const [newBlockAt, setNewBlockAt] = useState<number | null>(null);
  const [newBlock, setNewBlock] = useState("");
  const [blockMenu, setBlockMenu] = useState<number | null>(null);
  const [blockConvertOpen, setBlockConvertOpen] = useState(false);
  const [slashMenu, setSlashMenu] = useState<SlashState | null>(null);
  const [slashPos, setSlashPos] = useState<SlashMenuPosition | null>(null);
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
  const [draggingBlock, setDraggingBlock] = useState<number | null>(null);
  const [dropIndicator, setDropIndicator] = useState<DropIndicator | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [conflict, setConflict] = useState(false);
  const [selectionMenu, setSelectionMenu] = useState<SelectionMenu | null>(null);
  const [completion, setCompletion] = useState<WikiCompletion | null>(null);
  const [expectedHash, setExpectedHash] = useState(note.content_hash);
  const sourceRef = useRef<HTMLTextAreaElement>(null);
  const blockRef = useRef<HTMLTextAreaElement>(null);
  const newBlockRef = useRef<HTMLTextAreaElement>(null);
  const editorScrollRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ fromIndex: number; startY: number; moved: boolean; lastX: number; lastY: number } | null>(null);
  const dropRef = useRef<DropIndicator | null>(null);
  const suppressBlockClick = useRef(false);
  const [propsOpen, setPropsOpen] = useState(true);
  const [isNarrow, setIsNarrow] = useState(() =>
    typeof window === "undefined" ? false : window.matchMedia("(max-width: 1024px)").matches,
  );
  const [isPhone, setIsPhone] = useState(() =>
    typeof window === "undefined" ? false : window.matchMedia("(max-width: 767px)").matches,
  );
  const [selectedBlock, setSelectedBlock] = useState<number | null>(null);
  const [actionConvertOpen, setActionConvertOpen] = useState(false);
  const [touchDrag, setTouchDrag] = useState<{ fromIndex: number; x: number; y: number } | null>(null);
  const touchStartRef = useRef<TouchStart | null>(null);
  const touchDragRef = useRef<TouchDragState | null>(null);
  const touchTimerRef = useRef<number | null>(null);

  const blocks = useMemo(() => splitBlocks(body), [body]);
  const slashItems = useMemo(
    () => filterSlashItems(slashMenu?.query ?? "", lang),
    [slashMenu?.query, lang],
  );
  const dirty =
    title !== note.title ||
    icon !== (note.icon ?? "") ||
    cover !== (note.cover ?? "") ||
    JSON.stringify(tags) !== JSON.stringify(note.tags) ||
    JSON.stringify(aliases) !== JSON.stringify(note.aliases ?? []) ||
    body !== originalBody;

  useEffect(() => {
    setTitle(note.title);
    setIcon(note.icon ?? "");
    setCover(note.cover ?? "");
    setTags(note.tags);
    setAliases(note.aliases ?? []);
    setBody(stripFrontmatter(note.content));
    setExpectedHash(note.content_hash);
    setEditingBlock(null);
    setNewBlockAt(null);
    setNewBlock("");
    setBlockMenu(null);
    setSlashMenu(null);
    setCompletion(null);
    setSelectedBlock(null);
    setActionConvertOpen(false);
    setTouchDrag(null);
    touchDragRef.current = null;
    touchStartRef.current = null;
    setConflict(false);
    setSaveState("saved");
  }, [note.path, note.content_hash]);

  useEffect(() => {
    const narrow = window.matchMedia("(max-width: 1024px)");
    const phone = window.matchMedia("(max-width: 767px)");
    const update = () => {
      setIsNarrow(narrow.matches);
      setIsPhone(phone.matches);
      if (!narrow.matches) {
        setSelectedBlock(null);
        setActionConvertOpen(false);
        setTouchDrag(null);
        touchDragRef.current = null;
        touchStartRef.current = null;
      }
    };
    update();
    narrow.addEventListener("change", update);
    phone.addEventListener("change", update);
    return () => {
      narrow.removeEventListener("change", update);
      phone.removeEventListener("change", update);
    };
  }, []);

  useEffect(() => {
    if (selectedBlock !== null && selectedBlock >= blocks.length) {
      setSelectedBlock(null);
      setActionConvertOpen(false);
    }
  }, [blocks.length, selectedBlock]);

  useEffect(() => {
    setActionConvertOpen(false);
  }, [selectedBlock]);

  useEffect(() => {
    setSaveState(dirty ? "dirty" : "saved");
  }, [dirty]);

  useEffect(() => {
    onSaveStateChange(saveState);
  }, [saveState, onSaveStateChange]);

  async function save(overwrite = false) {
    if (saveState === "saving") return;
    setSaveState("saving");
    try {
      const frontmatter: Record<string, unknown> = {};
      if (title.trim() && title.trim() !== note.title) frontmatter.title = title.trim();
      const addedTags = tags.filter((tag) => !note.tags.includes(tag));
      const removedTags = note.tags.filter((tag) => !tags.includes(tag));
      if (addedTags.length) frontmatter.add_tags = addedTags;
      if (removedTags.length) frontmatter.remove_tags = removedTags;
      const originalAliases = note.aliases ?? [];
      const addedAliases = aliases.filter((alias) => !originalAliases.includes(alias));
      const removedAliases = originalAliases.filter((alias) => !aliases.includes(alias));
      if (addedAliases.length) frontmatter.add_aliases = addedAliases;
      if (removedAliases.length) frontmatter.remove_aliases = removedAliases;
      if (cover !== (note.cover ?? "")) frontmatter.cover = cover.trim() ? cover.trim() : null;
      if (icon !== (note.icon ?? "")) frontmatter.icon = icon.trim() ? icon.trim() : null;
      const payload: {
        frontmatter?: Record<string, unknown>;
        body?: string;
        expected_hash?: string;
      } = {};
      if (Object.keys(frontmatter).length > 0) payload.frontmatter = frontmatter;
      if (body !== originalBody) payload.body = body;
      if (!overwrite && expectedHash) payload.expected_hash = expectedHash;
      if (!payload.frontmatter && payload.body === undefined) {
        setSaveState("saved");
        return;
      }
      const updated = await apiClient.patchNote(note.path, payload);
      setExpectedHash(updated.content_hash);
      onSaved(updated);
      setSaveState("saved");
      setConflict(false);
      onToast(tr(lang, "已保存", "Saved"), "success");
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setConflict(true);
        setSaveState("error");
      } else {
        setSaveState("error");
        onToast(err instanceof Error ? err.message : tr(lang, "保存失败", "Save failed"), "error");
      }
    }
  }

  useEffect(() => {
    if (!dirty || saveState === "saving" || saveState === "error" || conflict) return;
    const timer = window.setTimeout(() => {
      void save();
    }, 1600);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty, title, tags, aliases, cover, icon, body, saveState, conflict]);

  async function toggleTask(index: number, checked: boolean) {
    try {
      const updated = await apiClient.patchNote(note.path, {
        toggle_task: { index, checked },
        expected_hash: expectedHash,
      });
      setExpectedHash(updated.content_hash);
      onSaved(updated);
      onToast(
        tr(lang, checked ? "已勾选待办" : "已取消勾选", checked ? "Task checked" : "Task unchecked"),
        "success",
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) setConflict(true);
      else onToast(err instanceof Error ? err.message : tr(lang, "待办更新失败", "Task update failed"), "error");
    }
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (matchesShortcut(event, prefs.shortcuts.save)) {
        event.preventDefault();
        void save();
      } else if (matchesShortcut(event, prefs.shortcuts.markdownSource)) {
        event.preventDefault();
        setSourceMode((v) => !v);
        setEditingBlock(null);
        setSlashMenu(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const closeSlash = useCallback(() => {
    setSlashMenu(null);
    setSlashPos(null);
  }, []);

  const openSlash = useCallback((anchor: "new" | "block", query: string, blockIndex = -1) => {
    setCompletion(null);
    setSelectionMenu(null);
    setSlashMenu({ anchor, blockIndex, query, selected: 0 });
  }, []);

  const updateSlashPosition = useCallback(() => {
    if (!slashMenu) {
      setSlashPos(null);
      return;
    }
    const element = slashMenu.anchor === "new" ? newBlockRef.current : blockRef.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    const viewport = window.visualViewport;
    const visibleTop = viewport ? viewport.offsetTop : 0;
    const visibleHeight = viewport ? viewport.height : window.innerHeight;
    const visibleBottom = visibleTop + visibleHeight;
    const visibleLeft = viewport ? viewport.offsetLeft : 0;
    const visibleWidth = viewport ? viewport.width : window.innerWidth;
    const margin = 8;
    const gap = 6;
    const width = Math.min(320, visibleWidth - margin * 2);
    const left = Math.max(visibleLeft + margin, Math.min(rect.left, visibleLeft + visibleWidth - width - margin));
    const aboveSpace = rect.top - visibleTop - gap - margin;
    const belowSpace = visibleBottom - rect.bottom - gap - margin;
    const phone = window.matchMedia("(max-width: 767px)").matches;
    const placement: "above" | "below" = phone
      ? aboveSpace >= 140 || aboveSpace >= belowSpace
        ? "above"
        : "below"
      : belowSpace < 240 && aboveSpace > belowSpace
        ? "above"
        : "below";
    const available = placement === "above" ? aboveSpace : belowSpace;
    setSlashPos({
      left,
      ...(placement === "above"
        ? { bottom: window.innerHeight - rect.top + gap }
        : { top: rect.bottom + gap }),
      maxHeight: Math.max(120, Math.min(380, available)),
      placement,
    });
  }, [slashMenu]);

  useEffect(() => {
    if (!slashMenu) {
      setSlashPos(null);
      return;
    }
    updateSlashPosition();
    const onReposition = () => updateSlashPosition();
    window.addEventListener("scroll", onReposition, true);
    window.addEventListener("resize", onReposition);
    const viewport = window.visualViewport;
    viewport?.addEventListener("resize", onReposition);
    viewport?.addEventListener("scroll", onReposition);
    return () => {
      window.removeEventListener("scroll", onReposition, true);
      window.removeEventListener("resize", onReposition);
      viewport?.removeEventListener("resize", onReposition);
      viewport?.removeEventListener("scroll", onReposition);
    };
  }, [slashMenu, editingBlock, newBlockAt, updateSlashPosition]);

  function completionFromTextarea(
    target: "block" | "new",
    textarea: HTMLTextAreaElement,
    x: number,
    y: number,
  ): WikiCompletion | null {
    if (!prefs.wikiComplete) return null;
    const cursor = textarea.selectionStart;
    const before = textarea.value.slice(0, cursor);
    const wiki = before.match(/(!?)\[\[([^\]\n]*)$/);
    if (wiki) {
      return {
        start: cursor - wiki[0].length,
        end: cursor,
        query: wiki[2],
        embed: wiki[1] === "!",
        tagMode: false,
        x,
        y,
        target,
      };
    }
    const tag = before.match(/(?:^|\s)#([^\s#]*)$/);
    if (tag) {
      const query = tag[1];
      return {
        start: cursor - query.length - 1,
        end: cursor,
        query,
        embed: false,
        tagMode: true,
        x,
        y,
        target,
      };
    }
    return null;
  }

  function openCompletionForTextarea(target: "block" | "new", textarea: HTMLTextAreaElement) {
    const rect = textarea.getBoundingClientRect();
    const completion = completionFromTextarea(
      target,
      textarea,
      Math.max(8, Math.min(rect.left + 24, window.innerWidth - 288)),
      Math.min(window.innerHeight - 250, rect.bottom + 6),
    );
    if (completion) setCompletion(completion);
  }

  useEffect(() => {
    if (!focusRequest) return;
    const textarea = focusRequest.target === "new" ? newBlockRef.current : blockRef.current;
    if (!textarea) return;
    textarea.focus();
    const max = textarea.value.length;
    const start = Math.min(focusRequest.start, max);
    const end = Math.min(focusRequest.end, max);
    textarea.setSelectionRange(start, end);
    if (focusRequest.completion) {
      openCompletionForTextarea(focusRequest.target, textarea);
    }
    setFocusRequest(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRequest, editingBlock, newBlockAt]);

  useEffect(() => {
    if (draggingBlock === null) return;
    const onMove = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      if (!drag.moved && Math.abs(event.clientY - drag.startY) > 4) {
        drag.moved = true;
      }
      drag.lastX = event.clientX;
      drag.lastY = event.clientY;
      updateDropIndicator(event.clientX, event.clientY);
    };
    const onUp = () => {
      const drag = dragRef.current;
      dragRef.current = null;
      setDraggingBlock(null);
      const indicator = dropRef.current;
      dropRef.current = null;
      setDropIndicator(null);
      if (!drag) return;
      if (!drag.moved) return;
      suppressBlockClick.current = true;
      window.setTimeout(() => {
        suppressBlockClick.current = false;
      }, 80);
      if (!indicator) return;
      const from = drag.fromIndex;
      let target = indicator.position === "before" ? indicator.index : indicator.index + 1;
      if (from < target) target -= 1;
      if (target === from) return;
      const next = [...blocks];
      const [moved] = next.splice(from, 1);
      next.splice(target, 0, moved);
      setBody(joinBlocks(next));
      setEditingBlock(null);
      onToast(tr(lang, "块顺序已更新", "Block order updated"), "success");
    };
    const onCancel = () => {
      dragRef.current = null;
      dropRef.current = null;
      setDraggingBlock(null);
      setDropIndicator(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draggingBlock, blocks, lang]);

  useEffect(() => {
    if (draggingBlock === null) return;
    const timer = window.setInterval(() => {
      const container = editorScrollRef.current;
      const drag = dragRef.current;
      if (!container || !drag) return;
      const rect = container.getBoundingClientRect();
      if (drag.lastY < rect.top + 54) container.scrollBy({ top: -14 });
      else if (drag.lastY > rect.bottom - 54) container.scrollBy({ top: 14 });
      updateDropIndicator(drag.lastX, drag.lastY);
    }, 60);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draggingBlock]);

  function isInteractiveTarget(target: EventTarget | null): boolean {
    const element = target as Element | null;
    if (!element?.closest) return false;
    return Boolean(
      element.closest(
        "button, a, input, label, textarea, select, summary, [contenteditable='true'], .wikilink, .inline-tag, .task-line",
      ),
    );
  }

  function clearBlockSelection() {
    setSelectedBlock(null);
    setActionConvertOpen(false);
  }

  function selectBlockForMobile(index: number) {
    setSelectedBlock(index);
    setActionConvertOpen(false);
    setEditingBlock(null);
    closeSlash();
    setCompletion(null);
    setSelectionMenu(null);
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }

  function enterBlockEdit(index: number) {
    const block = blocks[index];
    if (block === undefined) return;
    setSelectedBlock(null);
    setActionConvertOpen(false);
    setDraftBlock(block);
    setEditingBlock(index);
    closeSlash();
    setFocusRequest({ target: "block", start: block.length, end: block.length });
  }

  function handleBlockClick(event: React.MouseEvent, index: number) {
    if (!isNarrow || editingBlock !== null) return;
    if (suppressBlockClick.current) return;
    if (isInteractiveTarget(event.target)) return;
    if (selectedBlock === index) enterBlockEdit(index);
    else selectBlockForMobile(index);
  }

  function handleBlockPointerDown(event: React.PointerEvent, index: number) {
    if (!isNarrow || editingBlock !== null) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (isInteractiveTarget(event.target)) return;
    suppressBlockClick.current = false;
    if (touchTimerRef.current !== null) window.clearTimeout(touchTimerRef.current);
    const start: TouchStart = {
      index,
      startX: event.clientX,
      startY: event.clientY,
      pointerId: event.pointerId,
      wasSelected: selectedBlock === index,
      moved: false,
    };
    touchStartRef.current = start;
    touchTimerRef.current = window.setTimeout(() => {
      if (touchStartRef.current !== start) return;
      touchStartRef.current = null;
      touchTimerRef.current = null;
      setSelectedBlock(index);
      setActionConvertOpen(false);
      setEditingBlock(null);
      closeSlash();
      setCompletion(null);
      setSelectionMenu(null);
      touchDragRef.current = {
        fromIndex: index,
        pointerId: event.pointerId,
        lastX: start.startX,
        lastY: start.startY,
      };
      setTouchDrag({ fromIndex: index, x: start.startX, y: start.startY });
      if (navigator.vibrate) navigator.vibrate(10);
    }, 450);
  }

  function applyDrop(from: number, indicator: DropIndicator): number {
    let target = indicator.position === "before" ? indicator.index : indicator.index + 1;
    if (from < target) target -= 1;
    if (target === from) return from;
    const next = [...blocks];
    const [moved] = next.splice(from, 1);
    next.splice(target, 0, moved);
    setBody(joinBlocks(next));
    setEditingBlock(null);
    onToast(tr(lang, "块顺序已更新", "Block order updated"), "success");
    return target;
  }

  useEffect(() => {
    if (!isNarrow) return;
    const clearPending = () => {
      if (touchTimerRef.current !== null) {
        window.clearTimeout(touchTimerRef.current);
        touchTimerRef.current = null;
      }
      touchStartRef.current = null;
    };
    const onMove = (event: PointerEvent) => {
      const drag = touchDragRef.current;
      if (drag) {
        if (event.pointerId !== drag.pointerId) return;
        event.preventDefault();
        drag.lastX = event.clientX;
        drag.lastY = event.clientY;
        setTouchDrag((current) => (current ? { ...current, x: event.clientX, y: event.clientY } : current));
        updateDropIndicator(event.clientX, event.clientY);
        return;
      }
      const start = touchStartRef.current;
      if (!start || event.pointerId !== start.pointerId) return;
      if (!start.moved && Math.hypot(event.clientX - start.startX, event.clientY - start.startY) > 10) {
        start.moved = true;
        clearPending();
        suppressBlockClick.current = true;
        window.setTimeout(() => {
          suppressBlockClick.current = false;
        }, 400);
      }
    };
    const onUp = (event: PointerEvent) => {
      clearPending();
      const drag = touchDragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      touchDragRef.current = null;
      setTouchDrag(null);
      suppressBlockClick.current = true;
      window.setTimeout(() => {
        suppressBlockClick.current = false;
      }, 80);
      const indicator = dropRef.current;
      dropRef.current = null;
      setDropIndicator(null);
      if (indicator) {
        const nextIndex = applyDrop(drag.fromIndex, indicator);
        setSelectedBlock(nextIndex);
      } else {
        setSelectedBlock(drag.fromIndex);
      }
    };
    const onCancel = (event: PointerEvent) => {
      const drag = touchDragRef.current;
      if (drag && event.pointerId === drag.pointerId) {
        touchDragRef.current = null;
        setTouchDrag(null);
        dropRef.current = null;
        setDropIndicator(null);
        setSelectedBlock(drag.fromIndex);
      }
      clearPending();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && touchDragRef.current) {
        event.preventDefault();
        const drag = touchDragRef.current;
        touchDragRef.current = null;
        setTouchDrag(null);
        dropRef.current = null;
        setDropIndicator(null);
        setSelectedBlock(drag.fromIndex);
      }
    };
    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey);
      clearPending();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isNarrow, blocks, lang]);

  useEffect(() => {
    if (!touchDrag) return;
    const container = editorScrollRef.current;
    const previousTouchAction = container?.style.touchAction ?? "";
    if (container) container.style.touchAction = "none";
    document.body.style.userSelect = "none";
    const timer = window.setInterval(() => {
      const drag = touchDragRef.current;
      if (!container || !drag) return;
      const rect = container.getBoundingClientRect();
      if (drag.lastY < rect.top + 56) container.scrollBy({ top: -14 });
      else if (drag.lastY > rect.bottom - 56) container.scrollBy({ top: 14 });
      updateDropIndicator(drag.lastX, drag.lastY);
    }, 60);
    return () => {
      window.clearInterval(timer);
      if (container) container.style.touchAction = previousTouchAction;
      document.body.style.userSelect = "";
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [touchDrag !== null]);

  useEffect(() => {
    if (!isNarrow || selectedBlock === null) return;
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (!target?.closest) return;
      if (
        target.closest(
          ".block-row, .block-actionbar, .block-convert-popover, .slash-pop, .dropdown, .modal-overlay, .completion-menu, .sel-toolbar, .touch-block-ghost, .editor-mobile-toolbar",
        )
      ) {
        return;
      }
      clearBlockSelection();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !touchDragRef.current) clearBlockSelection();
    };
    window.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [isNarrow, selectedBlock]);

  function updateDropIndicator(clientX: number, clientY: number) {
    const container = editorScrollRef.current;
    if (!container) return;
    const rows = Array.from(container.querySelectorAll<HTMLElement>("[data-block-row]"));
    if (rows.length === 0) {
      dropRef.current = null;
      setDropIndicator(null);
      return;
    }
    let chosen: DropIndicator | null = null;
    for (const row of rows) {
      const rect = row.getBoundingClientRect();
      if (clientY >= rect.top && clientY <= rect.bottom) {
        const index = Number(row.dataset.blockRow);
        chosen = {
          index,
          position: clientY > rect.top + rect.height / 2 ? "after" : "before",
        };
        break;
      }
      if (clientY < rect.top) {
        chosen = { index: Number(row.dataset.blockRow), position: "before" };
        break;
      }
    }
    if (!chosen) {
      const last = rows[rows.length - 1];
      chosen = { index: Number(last.dataset.blockRow), position: "after" };
    }
    // Keep the line near the pointer horizontally irrelevant; x kept for future use.
    void clientX;
    dropRef.current = chosen;
    setDropIndicator(chosen);
  }

  function startBlockDrag(event: React.PointerEvent, index: number) {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.stopPropagation();
    dragRef.current = {
      fromIndex: index,
      startY: event.clientY,
      moved: false,
      lastX: event.clientX,
      lastY: event.clientY,
    };
    setDraggingBlock(index);
    setBlockMenu(null);
    setBlockConvertOpen(false);
  }

  function isSlashableTextBlock(block: string): boolean {
    const lines = block.split("\n");
    const first = lines[0] ?? "";
    if (first.trimStart().startsWith("```") || first.trimStart().startsWith("~~~")) return false;
    if (first.trimStart().startsWith("$$")) return false;
    if (/^\s*(?:---|\*\*\*|___)\s*$/.test(block)) return false;
    if (lines.length >= 2 && first.includes("|") && /^\|?\s*:?-{3,}/.test((lines[1] ?? "").trim())) {
      return false;
    }
    return true;
  }

  function handleBlockInput(value: string) {
    setDraftBlock(value);
    const blockIndex = editingBlock ?? -1;
    const textBlock =
      blockIndex >= 0 && isSlashableTextBlock(blocks[blockIndex] ?? "");
    if (textBlock && /^\/[^\s/]*$/.test(value)) {
      if (slashMenu?.anchor === "block" && slashMenu.blockIndex === blockIndex) {
        setSlashMenu({ ...slashMenu, query: value.slice(1), selected: 0 });
      } else {
        openSlash("block", value.slice(1), blockIndex);
      }
    } else if (slashMenu?.anchor === "block") {
      closeSlash();
    }
  }

  function handleNewBlockInput(value: string) {
    const previous = newBlock;
    setNewBlock(value);
    if (value === "") {
      if (slashMenu?.anchor === "new") {
        if (previous !== "") closeSlash();
        else setSlashMenu({ ...slashMenu, query: "", selected: 0 });
      }
      return;
    }
    if (/^\/[^\s/]*$/.test(value)) {
      if (slashMenu?.anchor === "new") {
        setSlashMenu({ ...slashMenu, query: value.slice(1), selected: 0 });
      } else {
        openSlash("new", value.slice(1));
      }
    } else if (slashMenu?.anchor === "new") {
      closeSlash();
    }
  }

  function handleSlashKey(event: React.KeyboardEvent<HTMLTextAreaElement>, target: "new" | "block"): boolean {
    if (!slashMenu) return false;
    if (slashMenu.anchor !== target) return false;
    if (target === "block" && slashMenu.blockIndex !== editingBlock) return false;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (slashItems.length > 0) {
        const delta = event.key === "ArrowDown" ? 1 : -1;
        const next = (slashMenu.selected + delta + slashItems.length) % slashItems.length;
        setSlashMenu({ ...slashMenu, selected: next });
      }
      return true;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (slashItems.length > 0) {
        insertSlash(slashItems[slashMenu.selected] ?? slashItems[0]);
      }
      return true;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (target === "new" && newBlock === "/") setNewBlock("");
      closeSlash();
      return true;
    }
    return false;
  }

  function commitBlock(index: number) {
    const next = [...blocks];
    next[index] = draftBlock;
    setBody(joinBlocks(next));
    setEditingBlock(index === editingBlock ? null : editingBlock);
    if (slashMenu?.anchor === "block") closeSlash();
  }

  function insertBlockAt(insertPos: number, content: string) {
    const next = [...blocks];
    next.splice(insertPos, 0, content);
    setBody(joinBlocks(next));
    return insertPos;
  }

  function insertSlash(item: SlashItemDef) {
    const slash = slashMenu;
    if (!slash) return;
    const skeleton = slashSkeleton(item, lang);
    closeSlash();
    if (slash.anchor === "new") {
      if (skeleton.newBlockAfter) {
        const insertPos = newBlockAt === null ? blocks.length : newBlockAt + 1;
        insertBlockAt(insertPos, skeleton.content);
        setNewBlock("");
        setNewBlockAt(insertPos);
        setFocusRequest({ target: "new", start: 0, end: 0 });
        return;
      }
      if (skeleton.emptyParagraph) {
        setNewBlock("");
        setFocusRequest({ target: "new", start: 0, end: 0 });
        return;
      }
      const insertPos = newBlockAt === null ? blocks.length : newBlockAt + 1;
      insertBlockAt(insertPos, skeleton.content);
      setNewBlock("");
      setNewBlockAt(null);
      setEditingBlock(insertPos);
      setDraftBlock(skeleton.content);
      const selection = skeleton.selection ?? {
        start: skeleton.content.length,
        end: skeleton.content.length,
      };
      setFocusRequest({
        target: "block",
        start: selection.start,
        end: selection.end,
        completion: skeleton.openCompletion,
      });
      return;
    }
    const index = slash.blockIndex;
    if (index < 0 || index >= blocks.length) return;
    if (skeleton.newBlockAfter) {
      const next = [...blocks];
      next[index] = skeleton.content;
      setBody(joinBlocks(next));
      setEditingBlock(null);
      setNewBlockAt(index);
      setNewBlock("");
      setFocusRequest({ target: "new", start: 0, end: 0 });
      return;
    }
    if (skeleton.emptyParagraph) {
      setEditingBlock(index);
      setDraftBlock("");
      setFocusRequest({ target: "block", start: 0, end: 0 });
      return;
    }
    const next = [...blocks];
    next[index] = skeleton.content;
    setBody(joinBlocks(next));
    setEditingBlock(index);
    setDraftBlock(skeleton.content);
    const selection = skeleton.selection ?? {
      start: skeleton.content.length,
      end: skeleton.content.length,
    };
    setFocusRequest({
      target: "block",
      start: selection.start,
      end: selection.end,
      completion: skeleton.openCompletion,
    });
  }

  function moveBlock(index: number, delta: number) {
    const target = index + delta;
    if (target < 0 || target >= blocks.length) return;
    const next = [...blocks];
    [next[index], next[target]] = [next[target], next[index]];
    setBody(joinBlocks(next));
    setBlockMenu(null);
    setBlockConvertOpen(false);
    if (editingBlock === index) setEditingBlock(target);
    onToast(delta < 0 ? tr(lang, "块已上移", "Block moved up") : tr(lang, "块已下移", "Block moved down"), "success");
  }

  function duplicateBlock(index: number) {
    const next = [...blocks];
    next.splice(index + 1, 0, blocks[index]);
    setBody(joinBlocks(next));
    setBlockMenu(null);
    setBlockConvertOpen(false);
    onToast(tr(lang, "块已复制", "Block duplicated"), "success");
  }

  function deleteBlock(index: number) {
    const next = blocks.filter((_, i) => i !== index);
    setBody(joinBlocks(next));
    if (editingBlock === index) setEditingBlock(null);
    setBlockMenu(null);
    setBlockConvertOpen(false);
    onToast(tr(lang, "块已删除", "Block deleted"), "success");
  }

  function replaceBlock(index: number, updated: string) {
    const next = [...blocks];
    next[index] = updated;
    setBody(joinBlocks(next));
    if (editingBlock === index) setDraftBlock(updated);
  }

  function blockPlainText(block: string): string {
    const lines = block.split("\n");
    const first = lines[0];
    if (/^>\s*\[![A-Za-z0-9_-]+\]/.test(first)) {
      return [first.replace(/^>\s*\[![^\]]+\]\s*/, ""), ...lines.slice(1).map((line) => line.replace(/^>\s?/, ""))]
        .join("\n")
        .trim();
    }
    if (/^\s*>\s?/.test(first)) {
      return lines.map((line) => line.replace(/^>\s?/, "")).join("\n").trim();
    }
    if (/^#{1,6}\s+/.test(first)) {
      return [first.replace(/^#{1,6}\s+/, ""), ...lines.slice(1)].join("\n").trim();
    }
    if (/^\s*[-*+]\s+\[[ xX]\]\s+/.test(first)) {
      return [first.replace(/^\s*[-*+]\s+\[[ xX]\]\s+/, ""), ...lines.slice(1)].join("\n").trim();
    }
    if (/^\s*(?:[-*+]|\d+\.)\s+/.test(first)) {
      return [first.replace(/^\s*(?:[-*+]|\d+\.)\s+/, ""), ...lines.slice(1)].join("\n").trim();
    }
    if (first.trim() === "---" || first.trim() === "***") return "";
    return block.trim();
  }

  function copyBlockText(index: number) {
    const text = blockPlainText(blocks[index] ?? "");
    setBlockMenu(null);
    setBlockConvertOpen(false);
    const pending = navigator.clipboard?.writeText(text);
    if (!pending) {
      onToast(tr(lang, "无法访问剪贴板", "Clipboard unavailable"), "error");
      return;
    }
    void pending.then(
      () => onToast(tr(lang, "块文本已复制", "Block text copied"), "success"),
      () => onToast(tr(lang, "无法访问剪贴板", "Clipboard unavailable"), "error"),
    );
  }

  function blockTypeOf(block: string): string {
    const first = block.split("\n")[0] ?? "";
    if (/^#\s/.test(first)) return "h1";
    if (/^##\s/.test(first)) return "h2";
    if (/^###\s/.test(first)) return "h3";
    if (/^\s*>\s*\[![A-Za-z0-9_-]+\]/.test(first)) return "callout";
    if (/^\s*>\s?/.test(first)) return "quote";
    if (/^\s*[-*+]\s+\[[ xX]\]\s+/.test(first)) return "todo";
    if (/^\s*[-*+]\s+/.test(first)) return "ul";
    if (/^\s*\d+\.\s+/.test(first)) return "ol";
    return "p";
  }

  function stripBlockMarkers(block: string): string {
    const lines = block.split("\n");
    const first = lines[0] ?? "";
    if (/^\s*>\s*\[![A-Za-z0-9_-]+\]/.test(first)) {
      const rest = [first.replace(/^>\s*\[![^\]]+\]\s*/, ""), ...lines.slice(1).map((line) => line.replace(/^>\s?/, ""))];
      return rest.join("\n").trim();
    }
    if (/^\s*>\s?/.test(first)) {
      return lines.map((line) => line.replace(/^>\s?/, "")).join("\n");
    }
    if (/^#{1,6}\s+/.test(first)) {
      return [first.replace(/^#{1,6}\s+/, ""), ...lines.slice(1)].join("\n");
    }
    if (/^\s*[-*+]\s+\[[ xX]\]\s+/.test(first)) {
      return [first.replace(/^\s*[-*+]\s+\[[ xX]\]\s+/, ""), ...lines.slice(1)].join("\n");
    }
    if (/^\s*(?:[-*+]|\d+\.)\s+/.test(first)) {
      return [first.replace(/^\s*(?:[-*+]|\d+\.)\s+/, ""), ...lines.slice(1)].join("\n");
    }
    return block;
  }

  function convertBlock(index: number, type: string) {
    const content = stripBlockMarkers(blocks[index] ?? "");
    const lines = content.split("\n");
    let updated = content;
    if (type === "h1") updated = `# ${content}`;
    else if (type === "h2") updated = `## ${content}`;
    else if (type === "h3") updated = `### ${content}`;
    else if (type === "ul") updated = `- ${content}`;
    else if (type === "ol") updated = `1. ${content}`;
    else if (type === "todo") updated = `- [ ] ${content}`;
    else if (type === "quote") updated = lines.map((line) => `> ${line}`).join("\n");
    else if (type === "callout") {
      updated = [lines[0] ? `> [!note] ${lines[0]}` : "> [!note] ", ...lines.slice(1).map((line) => `> ${line}`)].join("\n");
    } else updated = content;
    const next = [...blocks];
    next[index] = updated;
    setBody(joinBlocks(next));
    if (editingBlock === index) setDraftBlock(updated);
    setBlockMenu(null);
    setBlockConvertOpen(false);
    onToast(tr(lang, "块类型已转换", "Block type changed"), "success");
  }

  function openNewBlockAfter(index: number) {
    setBlockMenu(null);
    setBlockConvertOpen(false);
    setEditingBlock(null);
    setNewBlockAt(index);
    setNewBlock("");
    openSlash("new", "");
    setFocusRequest({ target: "new", start: 0, end: 0 });
  }

  function openNewBlockAtEnd() {
    setBlockMenu(null);
    setBlockConvertOpen(false);
    setEditingBlock(null);
    setNewBlockAt(blocks.length - 1);
    setNewBlock("");
    openSlash("new", "");
    setFocusRequest({ target: "new", start: 0, end: 0 });
  }

  function addBlock() {
    const text = newBlock.trim();
    if (!text) {
      setNewBlockAt(null);
      setNewBlock("");
      closeSlash();
      return;
    }
    const insertPos = newBlockAt === null ? blocks.length : newBlockAt + 1;
    insertBlockAt(insertPos, text);
    setNewBlock("");
    setNewBlockAt(null);
    closeSlash();
  }

  function insertToolbarItem(id: string) {
    const item = SLASH_ITEMS.find((entry) => entry.id === id);
    if (!item) return;
    const skeleton = slashSkeleton(item, lang);
    closeSlash();
    clearBlockSelection();
    const insertPos = blocks.length;
    if (skeleton.newBlockAfter) {
      insertBlockAt(insertPos, skeleton.content);
      setNewBlockAt(insertPos);
      setNewBlock("");
      setFocusRequest({ target: "new", start: 0, end: 0 });
      return;
    }
    if (skeleton.emptyParagraph) {
      setNewBlockAt(blocks.length - 1);
      setNewBlock("");
      setFocusRequest({ target: "new", start: 0, end: 0 });
      return;
    }
    insertBlockAt(insertPos, skeleton.content);
    setEditingBlock(insertPos);
    setDraftBlock(skeleton.content);
    const selection = skeleton.selection ?? {
      start: skeleton.content.length,
      end: skeleton.content.length,
    };
    setFocusRequest({
      target: "block",
      start: selection.start,
      end: selection.end,
      completion: skeleton.openCompletion,
    });
  }

  function isTableBlock(value: string): boolean {
    const lines = value.split("\n").map((line) => line.trim());
    if (lines.length < 2) return false;
    return lines[0].includes("|") && /^\|?\s*:?-{3,}/.test(lines[1]);
  }

  function tableCellRanges(value: string): { start: number; end: number }[] {
    const lines = value.split("\n");
    const ranges: { start: number; end: number }[] = [];
    let offset = 0;
    for (const line of lines) {
      const trimmed = line.trim();
      const isSeparator = /^\|?\s*:?-{3,}/.test(trimmed);
      if (trimmed.startsWith("|") && !isSeparator) {
        const pipes: number[] = [];
        for (let i = 0; i < line.length; i += 1) {
          if (line[i] === "|") pipes.push(offset + i);
        }
        for (let k = 0; k + 1 < pipes.length; k += 1) {
          let start = pipes[k] + 1;
          let end = pipes[k + 1];
          while (start < end && /\s/.test(value[start] ?? "")) start += 1;
          while (end > start && /\s/.test(value[end - 1] ?? "")) end -= 1;
          ranges.push({ start, end });
        }
      }
      offset += line.length + 1;
    }
    return ranges;
  }

  function handleTableTab(event: React.KeyboardEvent<HTMLTextAreaElement>, backwards: boolean): boolean {
    if (editingBlock === null) return false;
    const textarea = blockRef.current;
    if (!textarea) return false;
    const value = textarea.value;
    if (!isTableBlock(value)) return false;
    const ranges = tableCellRanges(value);
    if (ranges.length === 0) return false;
    event.preventDefault();
    const cursor = textarea.selectionStart;
    let current = ranges.findIndex((range) => cursor >= range.start && cursor <= range.end);
    if (current === -1) current = ranges.findIndex((range) => range.start >= cursor);
    if (current === -1) current = ranges.length - 1;
    const next = current + (backwards ? -1 : 1);
    if (next >= 0 && next < ranges.length) {
      const range = ranges[next];
      textarea.focus();
      textarea.setSelectionRange(range.start, range.end);
      return true;
    }
    if (backwards) {
      const first = ranges[0];
      textarea.focus();
      textarea.setSelectionRange(first.start, first.end);
      return true;
    }
    const headerLine = value.split("\n").find((line) => line.trim().startsWith("|") && !/^\|?\s*:?-{3,}/.test(line.trim())) ?? "";
    const pipeCount = [...headerLine].filter((ch) => ch === "|").length;
    const cols = Math.max(1, pipeCount - 1);
    const row = `| ${Array(cols).fill("  ").join(" | ")} |`;
    const updated = `${value.replace(/\s+$/, "")}\n${row}`;
    setDraftBlock(updated);
    const rowStart = updated.length - row.length;
    const firstCellStart = rowStart + 2;
    setFocusRequest({ target: "block", start: firstCellStart, end: firstCellStart });
    return true;
  }

  function trackSelection(target: "source" | "block", event: React.MouseEvent | React.KeyboardEvent) {
    const textarea = target === "source" ? sourceRef.current : blockRef.current;
    if (!textarea) return;
    const { selectionStart, selectionEnd } = textarea;
    if (selectionStart === selectionEnd) {
      setSelectionMenu(null);
      return;
    }
    const x = "clientX" in event ? event.clientX : textarea.getBoundingClientRect().left + 80;
    const y = "clientY" in event ? event.clientY : textarea.getBoundingClientRect().top + 24;
    setSelectionMenu({ x, y: Math.max(60, y - 44), target });
  }

  function wrapSelection(before: string, after: string) {
    const target = selectionMenu?.target;
    if (!target) return;
    const textarea = target === "source" ? sourceRef.current : blockRef.current;
    if (!textarea) return;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const value = textarea.value;
    const next = `${value.slice(0, start)}${before}${value.slice(start, end)}${after}${value.slice(end)}`;
    if (target === "source") setBody(next);
    else setDraftBlock(next);
    setSelectionMenu(null);
    requestAnimationFrame(() => {
      textarea.focus();
      textarea.setSelectionRange(start + before.length, end + before.length);
    });
  }

  function detectCompletion(target: "source" | "block" | "new", event: React.KeyboardEvent | React.MouseEvent) {
    if (!prefs.wikiComplete) {
      setCompletion(null);
      return;
    }
    const textarea =
      target === "source"
        ? sourceRef.current
        : target === "new"
          ? newBlockRef.current
          : blockRef.current;
    if (!textarea) return;
    const rect = textarea.getBoundingClientRect();
    const x = "clientX" in event ? event.clientX : rect.left + 24;
    const y = "clientY" in event ? event.clientY : rect.top + 24;
    const cursor = textarea.selectionStart;
    const before = textarea.value.slice(0, cursor);
    const wiki = before.match(/(!?)\[\[([^\]\n]*)$/);
    if (wiki) {
      setCompletion({
        start: cursor - wiki[0].length,
        end: cursor,
        query: wiki[2],
        embed: wiki[1] === "!",
        tagMode: false,
        x,
        y: y + 18,
        target,
      });
      return;
    }
    const tag = before.match(/(?:^|\s)#([^\s#]*)$/);
    if (tag) {
      const query = tag[1];
      setCompletion({
        start: cursor - query.length - 1,
        end: cursor,
        query,
        embed: false,
        tagMode: true,
        x,
        y: y + 18,
        target,
      });
      return;
    }
    setCompletion(null);
  }

  function insertCompletion(value: string) {
    if (!completion) return;
    const textarea =
      completion.target === "source"
        ? sourceRef.current
        : completion.target === "new"
          ? newBlockRef.current
          : blockRef.current;
    if (!textarea) return;
    const current = textarea.value;
    const next = `${current.slice(0, completion.start)}${value}${current.slice(completion.end)}`;
    if (completion.target === "source") setBody(next);
    else if (completion.target === "new") setNewBlock(next);
    else setDraftBlock(next);
    const cursor = completion.start + value.length;
    setCompletion(null);
    requestAnimationFrame(() => {
      textarea.focus();
      textarea.setSelectionRange(cursor, cursor);
    });
  }

  const allTags = useMemo(
    () => Array.from(new Set(allNotes.flatMap((item) => item.tags))).sort((a, b) => a.localeCompare(b)),
    [allNotes],
  );

  const completionCandidates = useMemo(() => {
    if (!completion) {
      return { notes: [] as NoteSummary[], attachments: [] as AttachmentInfo[], tags: [] as string[] };
    }
    const q = completion.query.toLowerCase();
    if (completion.tagMode) {
      return {
        notes: [] as NoteSummary[],
        attachments: [] as AttachmentInfo[],
        tags: allTags.filter((tag) => tag.toLowerCase().includes(q)).slice(0, 8),
      };
    }
    if (completion.embed) {
      return {
        notes: [] as NoteSummary[],
        attachments: attachments
          .filter((item) => item.path.toLowerCase().includes(q) || item.path.split("/").pop()?.toLowerCase().includes(q))
          .slice(0, 8),
        tags: [] as string[],
      };
    }
    const notes = allNotes
      .filter((item) => {
        if (item.path === note.path) return false;
        return (
          item.title.toLowerCase().includes(q) ||
          item.path.toLowerCase().includes(q) ||
          (item.aliases ?? []).some((alias) => alias.toLowerCase().includes(q))
        );
      })
      .slice(0, 8);
    return { notes, attachments: [] as AttachmentInfo[], tags: [] as string[] };
  }, [completion, allNotes, attachments, note.path, allTags]);

  const coverSrc = cover.startsWith("http://") || cover.startsWith("https://")
    ? cover
    : `/api/asset/${encodePath(cover)}`;

  const newBlockEditor = (newBlockAt !== null) && (
    <div className="add-block new-block-editor">
      <textarea
        ref={newBlockRef}
        className="block-editor"
        value={newBlock}
        autoFocus
        onChange={(e) => handleNewBlockInput(e.target.value)}
        onMouseUp={(e) => detectCompletion("new", e)}
        onKeyUp={(e) => detectCompletion("new", e)}
        onKeyDown={(e) => {
          if (handleSlashKey(e, "new")) return;
          if (e.key === "Escape") {
            setNewBlockAt(null);
            setNewBlock("");
            closeSlash();
          } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            addBlock();
          }
        }}
        onBlur={(event) => {
          if ((event.relatedTarget as Element | null)?.closest?.(".slash-pop")) return;
          if (newBlock.trim() === "") setNewBlockAt(null);
          closeSlash();
        }}
        placeholder={tr(lang, "输入内容；输入 / 打开块类型", "Type here; type / for block types")}
        spellCheck={prefs.spellcheck}
        aria-label={tr(lang, "新块", "New block")}
      />
      <div className="add-block-actions">
        <button type="button" className="btn btn-primary btn-xs" onClick={addBlock}>
          {tr(lang, "添加块", "Add block")}
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-xs"
          onClick={() => {
            setNewBlockAt(null);
            setNewBlock("");
            closeSlash();
          }}
        >
          {tr(lang, "取消", "Cancel")}
        </button>
      </div>
    </div>
  );

  return (
    <div className="editor-view">
      <div className="editor-toolbar">
        <div className="editor-meta">
          <span>{tr(lang, "创建", "Created")} {formatDateTime(note.created, prefs)}</span>
          <span>{tr(lang, "更新", "Updated")} {formatDateTime(note.updated, prefs)}</span>
        </div>
        <div className="editor-toolbar-actions">
          <button type="button" className="btn btn-ghost btn-xs" onClick={() => setPropsOpen((v) => !v)}>
            {tr(lang, "属性", "Properties")}
          </button>
          <button type="button" className="btn btn-ghost btn-xs" onClick={onOpenHistory}>
            {tr(lang, "历史", "History")}
          </button>
          <button
            type="button"
            className={cn("btn btn-ghost btn-xs", sourceMode && "active")}
            onClick={() => {
              setSourceMode((v) => !v);
              setEditingBlock(null);
              setNewBlockAt(null);
              setSelectedBlock(null);
              setActionConvertOpen(false);
              closeSlash();
            }}
          >
            <FileCode2 className="size-3.5" />
            {sourceMode ? tr(lang, "块编辑", "Blocks") : tr(lang, "源码模式", "Source")}
          </button>
          <button type="button" className="btn btn-primary btn-xs" onClick={() => void save()} disabled={!dirty || saveState === "saving"}>
            <Save className="size-3.5" /> {tr(lang, "保存", "Save")}
          </button>
        </div>
      </div>

      <div className="editor-scroll" ref={editorScrollRef}>
        <article className="editor-page" style={{ maxWidth: prefs.pageWidth === "narrow" ? 680 : prefs.pageWidth === "wide" ? 920 : 780 }}>
          {prefs.showCover && cover && (
            <div className="cover">
              <img src={coverSrc} alt="" onError={(e) => ((e.target as HTMLImageElement).style.display = "none")} />
              <div className="cover-actions">
                <button type="button" className="btn btn-xs" onClick={() => setCover("")}>
                  {tr(lang, "移除封面", "Remove cover")}
                </button>
              </div>
            </div>
          )}

          <div className="editor-head">
            <input
              className="page-icon-input"
              value={icon}
              onChange={(e) => setIcon(e.target.value)}
              placeholder="🪨"
              aria-label={tr(lang, "页面图标", "Page icon")}
              maxLength={8}
            />
            <input
              className="title-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={tr(lang, "无标题", "Untitled")}
              aria-label={tr(lang, "标题", "Title")}
            />
          </div>

          {propsOpen && (
            <div className="props">
              <div className="prop-row">
                <span className="prop-label">{tr(lang, "标签", "Tags")}</span>
                <div className="prop-values">
                  {tags.map((tag) => (
                    <span key={tag} className="tag-chip">
                      #{tag}
                      <button type="button" onClick={() => setTags((list) => list.filter((item) => item !== tag))} aria-label={tr(lang, "移除标签", "Remove tag")}>
                        <X className="size-3" />
                      </button>
                    </span>
                  ))}
                  <input
                    className="prop-input"
                    value={tagInput}
                    onChange={(e) => setTagInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && tagInput.trim()) {
                        e.preventDefault();
                        const value = tagInput.trim().replace(/^#/, "");
                        if (value && !tags.includes(value)) setTags((list) => [...list, value]);
                        setTagInput("");
                      }
                    }}
                    placeholder={tr(lang, "添加标签", "Add tag")}
                  />
                </div>
              </div>
              <div className="prop-row">
                <span className="prop-label">{tr(lang, "别名", "Aliases")}</span>
                <div className="prop-values">
                  {aliases.map((alias) => (
                    <span key={alias} className="tag-chip alias-chip">
                      {alias}
                      <button type="button" onClick={() => setAliases((list) => list.filter((item) => item !== alias))} aria-label={tr(lang, "移除别名", "Remove alias")}>
                        <X className="size-3" />
                      </button>
                    </span>
                  ))}
                  <input
                    className="prop-input"
                    value={aliasInput}
                    onChange={(e) => setAliasInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && aliasInput.trim()) {
                        e.preventDefault();
                        const value = aliasInput.trim();
                        if (!aliases.includes(value)) setAliases((list) => [...list, value]);
                        setAliasInput("");
                      }
                    }}
                    placeholder={tr(lang, "添加别名", "Add alias")}
                  />
                </div>
              </div>
              <div className="prop-row">
                <span className="prop-label">{tr(lang, "封面", "Cover")}</span>
                <input
                  className="prop-input wide"
                  value={cover}
                  onChange={(e) => setCover(e.target.value)}
                  placeholder={tr(lang, "附件路径或图片链接", "Attachment path or image URL")}
                />
              </div>
              <div className="prop-row">
                <span className="prop-label">{tr(lang, "图标", "Icon")}</span>
                <input
                  className="prop-input"
                  value={icon}
                  onChange={(e) => setIcon(e.target.value)}
                  placeholder="🪨"
                  maxLength={16}
                />
                <span className="prop-label ml-4">{tr(lang, "文件", "File")}</span>
                <span className="mono prop-path">{note.path}</span>
              </div>
            </div>
          )}

          {sourceMode ? (
            <textarea
              ref={sourceRef}
              className="source-editor"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              onMouseUp={(e) => {
                detectCompletion("source", e);
                trackSelection("source", e);
              }}
              onKeyUp={(e) => {
                detectCompletion("source", e);
                trackSelection("source", e);
              }}
              spellCheck={prefs.spellcheck}
              aria-label={tr(lang, "Markdown 源码", "Markdown source")}
            />
          ) : (
            <div className="blocks">
              {newBlockAt === -1 && newBlockEditor}
              {blocks.map((block, index) => (
                <div key={`${index}-${block.slice(0, 12)}`}>
                  <div
                    data-block-row={index}
                    className={cn(
                      "block-row",
                      editingBlock === index && "editing",
                      blockMenu === index && "menu-open",
                      draggingBlock === index && "dragging",
                      selectedBlock === index && "selected",
                      touchDrag?.fromIndex === index && "touch-dragging",
                      dropIndicator?.index === index && dropIndicator.position === "before" && "drop-before",
                      dropIndicator?.index === index && dropIndicator.position === "after" && "drop-after",
                    )}
                    onClick={(event) => handleBlockClick(event, index)}
                    onPointerDown={(event) => handleBlockPointerDown(event, index)}
                    onContextMenu={(event) => {
                      if (isNarrow && editingBlock !== index) event.preventDefault();
                    }}
                  >
                    {!isNarrow && <div className="block-handle">
                      <button
                        type="button"
                        className="handle-btn"
                        title={tr(lang, "在下方添加块", "Add block below")}
                        onClick={() => openNewBlockAfter(index)}
                      >
                        +
                      </button>
                      <button
                        type="button"
                        className="handle-btn grip-btn"
                        title={tr(lang, "拖拽排序 / 点击打开块菜单", "Drag to reorder / click for block menu")}
                        onPointerDown={(event) => startBlockDrag(event, index)}
                        onPointerUp={() => {
                          const drag = dragRef.current;
                          if (drag && !drag.moved) {
                            dragRef.current = null;
                            dropRef.current = null;
                            setDraggingBlock(null);
                            setDropIndicator(null);
                          }
                        }}
                        onClick={() => {
                          if (suppressBlockClick.current) return;
                          setBlockMenu(blockMenu === index ? null : index);
                          setBlockConvertOpen(false);
                        }}
                      >
                        ⠿
                      </button>
                      {blockMenu === index && (
                        <div className="block-menu-anchor">
                          <div className="dropdown block-menu" role="menu">
                            <button
                              type="button"
                              className="menu-item"
                              onMouseEnter={() => setBlockConvertOpen(true)}
                              onClick={() => setBlockConvertOpen((v) => !v)}
                            >
                              <span>{tr(lang, "转换类型", "Turn into")}</span>
                              <ChevronRight className="size-3.5 ml-auto" />
                            </button>
                            <div className="menu-sep" />
                            <button
                              type="button"
                              className="menu-item"
                              disabled={index === 0}
                              onClick={() => moveBlock(index, -1)}
                            >
                              {tr(lang, "上移一块", "Move up")}
                            </button>
                            <button
                              type="button"
                              className="menu-item"
                              disabled={index === blocks.length - 1}
                              onClick={() => moveBlock(index, 1)}
                            >
                              {tr(lang, "下移一块", "Move down")}
                            </button>
                            <button type="button" className="menu-item" onClick={() => duplicateBlock(index)}>
                              <Copy className="size-3.5" /> {tr(lang, "复制此块", "Duplicate block")}
                            </button>
                            <button type="button" className="menu-item" onClick={() => copyBlockText(index)}>
                              <Link className="size-3.5" /> {tr(lang, "复制块文本", "Copy block text")}
                            </button>
                            <div className="menu-sep" />
                            <button type="button" className="menu-item danger" onClick={() => deleteBlock(index)}>
                              <Trash2 className="size-3.5" /> {tr(lang, "删除此块", "Delete block")}
                            </button>
                          </div>
                          {blockConvertOpen && (
                            <div className="dropdown block-submenu" role="menu">
                              <div className="pop-label">{tr(lang, "转换为", "Turn into")}</div>
                              {BLOCK_CONVERT_TYPES.map((type) => {
                                const current = blockTypeOf(block) === type.id;
                                return (
                                  <button
                                    key={type.id}
                                    type="button"
                                    className="menu-item"
                                    disabled={current}
                                    onClick={() => convertBlock(index, type.id)}
                                  >
                                    <span>{tr(lang, type.zh, type.en)}</span>
                                    {current && <span className="badge ml-auto">{tr(lang, "当前", "Current")}</span>}
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      )}
                    </div>}
                    {editingBlock === index ? (
                      <textarea
                        ref={blockRef}
                        className="block-editor"
                        value={draftBlock}
                        autoFocus
                        onChange={(e) => handleBlockInput(e.target.value)}
                        onBlur={(event) => {
                          if ((event.relatedTarget as Element | null)?.closest?.(".slash-pop")) return;
                          commitBlock(index);
                        }}
                        onKeyDown={(e) => {
                          if (handleSlashKey(e, "block")) return;
                          if ((e.key === "Tab" || e.key === "Enter") && isTableBlock(e.currentTarget.value)) {
                            if (handleTableTab(e, e.shiftKey)) return;
                          }
                          if (e.key === "Escape") {
                            setEditingBlock(null);
                            closeSlash();
                          } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                            e.preventDefault();
                            commitBlock(index);
                          }
                        }}
                        onMouseUp={(e) => {
                          detectCompletion("block", e);
                          trackSelection("block", e);
                        }}
                        onKeyUp={(e) => {
                          detectCompletion("block", e);
                          trackSelection("block", e);
                        }}
                        spellCheck={prefs.spellcheck}
                      />
                    ) : (
                      <BlockContent
                        block={block}
                        blockIndex={index}
                        blocks={blocks}
                        lang={lang}
                        onDoubleClick={() => {
                          setDraftBlock(block);
                          setEditingBlock(index);
                          if (/^\/[^\s/]*$/.test(block) && isSlashableTextBlock(block)) {
                            openSlash("block", block.slice(1), index);
                          } else closeSlash();
                        }}
                        onWiki={onWiki}
                        onTag={onOpenTag}
                        onToggleTask={toggleTask}
                        onToast={onToast}
                        onChangeBlock={(updated) => replaceBlock(index, updated)}
                      />
                    )}
                  </div>
                  {newBlockAt === index && newBlockEditor}
                </div>
              ))}

              {blocks.length === 0 && newBlockAt === null && (
                <p className="editor-placeholder">
                  {tr(lang, "开始写点什么吧。输入 / 插入块，输入 [[ 链接笔记，输入 # 添加标签。", "Start writing. Type / to insert a block, [[ to link a note, or # to add a tag.")}
                </p>
              )}

              {newBlockAt === null && (
                <button type="button" className="add-block-btn" onClick={openNewBlockAtEnd}>
                  + {tr(lang, "添加块", "Add a block")}
                </button>
              )}
            </div>
          )}

          {(note.backlinks?.length ?? 0) > 0 && (
            <div className="backlinks-inline">
              <h3>{tr(lang, "反向链接", "Backlinks")}</h3>
              {note.backlinks.map((source) => (
                <button key={source} type="button" className="backlink-item" onClick={() => onOpenNote(source)}>
                  <span className="backlink-icon">↗</span>
                  <span className="mono">{source}</span>
                </button>
              ))}
            </div>
          )}
        </article>
      </div>

      {isNarrow && selectedBlock !== null && editingBlock === null && !touchDrag && (
        <div className="block-actionbar" role="toolbar" aria-label={tr(lang, "块操作", "Block actions")}>
          <button
            type="button"
            onClick={() => setActionConvertOpen((value) => !value)}
            aria-expanded={actionConvertOpen}
          >
            <Type className="size-4" />
            <span>{tr(lang, "转换类型", "Convert")}</span>
          </button>
          <button
            type="button"
            disabled={selectedBlock === 0}
            onClick={() => {
              const target = selectedBlock - 1;
              if (target < 0) return;
              moveBlock(selectedBlock, -1);
              setSelectedBlock(target);
            }}
          >
            <ArrowUp className="size-4" />
            <span>{tr(lang, "上移", "Up")}</span>
          </button>
          <button
            type="button"
            disabled={selectedBlock >= blocks.length - 1}
            onClick={() => {
              const target = selectedBlock + 1;
              if (target >= blocks.length) return;
              moveBlock(selectedBlock, 1);
              setSelectedBlock(target);
            }}
          >
            <ArrowDown className="size-4" />
            <span>{tr(lang, "下移", "Down")}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const index = selectedBlock;
              duplicateBlock(index);
              setSelectedBlock(index + 1);
            }}
          >
            <Copy className="size-4" />
            <span>{tr(lang, "复制", "Duplicate")}</span>
          </button>
          <button
            type="button"
            className="danger"
            onClick={() => {
              const index = selectedBlock;
              deleteBlock(index);
              setSelectedBlock(null);
              setActionConvertOpen(false);
            }}
          >
            <Trash2 className="size-4" />
            <span>{tr(lang, "删除", "Delete")}</span>
          </button>
          <button type="button" onClick={clearBlockSelection} aria-label={tr(lang, "取消选中", "Clear selection")}>
            <X className="size-4" />
            <span>{tr(lang, "取消", "Cancel")}</span>
          </button>
        </div>
      )}

      {isNarrow && actionConvertOpen && selectedBlock !== null && (
        <div className="block-convert-popover" role="menu">
          <div className="pop-label">{tr(lang, "转换为", "Turn into")}</div>
          {BLOCK_CONVERT_TYPES.map((type) => {
            const current = blockTypeOf(blocks[selectedBlock] ?? "") === type.id;
            return (
              <button
                key={type.id}
                type="button"
                className="menu-item"
                disabled={current}
                onClick={() => {
                  convertBlock(selectedBlock, type.id);
                  setActionConvertOpen(false);
                }}
              >
                <span>{tr(lang, type.zh, type.en)}</span>
                {current && <span className="badge ml-auto">{tr(lang, "当前", "Current")}</span>}
              </button>
            );
          })}
        </div>
      )}

      {isPhone && !sourceMode && (
        <div className="editor-mobile-toolbar" role="toolbar" aria-label={tr(lang, "编辑工具栏", "Editor toolbar")}>
          <button type="button" onClick={() => insertToolbarItem("h2")}>
            <Heading2 className="size-4" />
            <span>{tr(lang, "标题", "Heading")}</span>
          </button>
          <button type="button" onClick={() => insertToolbarItem("todo")}>
            <CheckSquare className="size-4" />
            <span>{tr(lang, "待办", "To-do")}</span>
          </button>
          <button type="button" onClick={() => insertToolbarItem("wikilink")}>
            <Link className="size-4" />
            <span>{tr(lang, "双链", "Link")}</span>
          </button>
          <button type="button" onClick={() => insertToolbarItem("code")}>
            <Code className="size-4" />
            <span>{tr(lang, "代码", "Code")}</span>
          </button>
          <button type="button" onClick={() => insertToolbarItem("table")}>
            <Table2 className="size-4" />
            <span>{tr(lang, "表格", "Table")}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setSelectedBlock(null);
              setActionConvertOpen(false);
              setEditingBlock(null);
              openNewBlockAtEnd();
            }}
          >
            <Type className="size-4" />
            <span>/ {tr(lang, "块", "Block")}</span>
          </button>
        </div>
      )}

      {touchDrag && (
        <div
          className="touch-block-ghost"
          style={{ left: touchDrag.x, top: touchDrag.y }}
        >
          {blockPlainText(blocks[touchDrag.fromIndex] ?? "").slice(0, 120) || tr(lang, "空块", "Empty block")}
        </div>
      )}

      {slashMenu && slashPos && (
        <SlashMenu
          lang={lang}
          items={slashItems}
          selected={slashMenu.selected}
          position={slashPos}
          onHover={(index) => setSlashMenu((current) => (current ? { ...current, selected: index } : current))}
          onPick={(index) => {
            const item = slashItems[index];
            if (item) insertSlash(item);
          }}
        />
      )}

      {selectionMenu && (
        <div className="sel-toolbar" style={{ left: selectionMenu.x, top: selectionMenu.y }}>
          <button type="button" title={tr(lang, "加粗", "Bold")} onClick={() => wrapSelection("**", "**")}><Bold className="size-3.5" /></button>
          <button type="button" title={tr(lang, "斜体", "Italic")} onClick={() => wrapSelection("*", "*")}><Italic className="size-3.5" /></button>
          <button type="button" title={tr(lang, "行内代码", "Inline code")} onClick={() => wrapSelection("`", "`")}><Code className="size-3.5" /></button>
          <button type="button" title={tr(lang, "链接", "Link")} onClick={() => wrapSelection("[", "](https://)")}><Link className="size-3.5" /></button>
          <button type="button" title={tr(lang, "双链", "Wiki link")} onClick={() => wrapSelection("[[", "]]")}>[[ ]]</button>
        </div>
      )}

      {completion && (
        <div
          className="completion-menu"
          style={{ left: completion.x, top: completion.y }}
          onMouseDown={(event) => event.preventDefault()}
        >
          {completion.tagMode && (
            <>
              {completionCandidates.tags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  className="menu-item"
                  onClick={() => insertCompletion(`#${tag} `)}
                >
                  <span className="truncate">#{tag}</span>
                </button>
              ))}
              {completion.query &&
                !completionCandidates.tags.some(
                  (tag) => tag.toLowerCase() === completion.query.toLowerCase(),
                ) && (
                  <button
                    type="button"
                    className="menu-item"
                    onClick={() => insertCompletion(`#${completion.query} `)}
                  >
                    {tr(lang, `创建标签 #${completion.query}`, `Create tag #${completion.query}`)}
                  </button>
                )}
              {completionCandidates.tags.length === 0 && !completion.query && (
                <div className="muted-text p-2">{tr(lang, "还没有标签", "No tags yet")}</div>
              )}
            </>
          )}
          {!completion.tagMode && completionCandidates.notes.map((candidate) => (
            <button
              key={candidate.path}
              type="button"
              className="menu-item"
              onClick={() => insertCompletion(`[[${candidate.title || candidate.path.replace(/\.md$/i, "")}]]`)}
            >
              <span className="truncate">{candidate.title || candidate.path}</span>
              <span className="ml-auto mono text-xs opacity-60">{candidate.path}</span>
            </button>
          ))}
          {!completion.tagMode &&
            completionCandidates.attachments.map((item) => (
              <button
                key={item.path}
                type="button"
                className="menu-item"
                onClick={() => insertCompletion(`![[${item.path}]]`)}
              >
                <span className="truncate">{item.path.split("/").pop()}</span>
                <span className="ml-auto mono text-xs opacity-60">{item.path}</span>
              </button>
            ))}
          {!completion.tagMode &&
            completionCandidates.notes.length === 0 &&
            completionCandidates.attachments.length === 0 && (
              <button
                type="button"
                className="menu-item"
                onClick={() => insertCompletion(`${completion.embed ? "![[" : "[["}${completion.query}]]`)}
              >
                {tr(lang, `创建链接：${completion.query || "新笔记"}`, `Link: ${completion.query || "new note"}`)}
              </button>
            )}
        </div>
      )}

      <Modal
        open={conflict}
        title={tr(lang, "笔记已在别处修改", "This note changed elsewhere")}
        onClose={() => setConflict(false)}
        footer={
          <>
            <button type="button" className="btn btn-outline" onClick={() => { setConflict(false); onReload(); }}>
              {tr(lang, "载入最新内容", "Load latest")}
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => {
                setConflict(false);
                void save(true);
              }}
            >
              {tr(lang, "用当前内容覆盖", "Overwrite with mine")}
            </button>
          </>
        }
      >
        <p className="text-sm text-[var(--muted-foreground)]">
          {tr(
            lang,
            "这篇笔记在你编辑期间被其他程序或窗口修改了。你可以先载入最新内容，或选择用当前编辑内容覆盖。",
            "The note was changed by another program or window while you were editing. Load the latest version, or overwrite it with your edits.",
          )}
        </p>
      </Modal>
    </div>
  );
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

function BlockContent({
  block,
  blockIndex,
  blocks,
  lang,
  onDoubleClick,
  onWiki,
  onTag,
  onToggleTask,
  onToast,
  onChangeBlock,
}: {
  block: string;
  blockIndex: number;
  blocks: string[];
  lang: Lang;
  onDoubleClick: () => void;
  onWiki: (target: string, embed: boolean) => void;
  onTag: (tag: string) => void;
  onToggleTask: (index: number, checked: boolean) => void;
  onToast: (text: string, tone?: "info" | "error" | "success") => void;
  onChangeBlock: (updated: string) => void;
}) {
  const lines = block.split("\n");
  const first = lines[0] ?? "";
  const handlers = { onWiki, onTag };
  if (/^\s*(?:---|\*\*\*|___)\s*$/.test(block)) {
    return <hr className="blk-divider" onDoubleClick={onDoubleClick} />;
  }
  if (/^\s*>\s*\[![A-Za-z0-9_-]+\]/.test(first)) {
    return (
      <CalloutBlock
        block={block}
        lang={lang}
        onDoubleClick={onDoubleClick}
        onWiki={onWiki}
        onTag={onTag}
      />
    );
  }
  if (first.trimStart().startsWith("$$")) {
    return <MathBlock block={block} lang={lang} onDoubleClick={onDoubleClick} />;
  }
  if (
    lines.length >= 2 &&
    first.includes("|") &&
    /^\|?\s*:?-{3,}/.test((lines[1] ?? "").trim())
  ) {
    const header = splitTableRow(first);
    const bodyRows = lines
      .slice(2)
      .filter((line) => line.includes("|"))
      .map(splitTableRow);
    return (
      <div className="tbl-wrap" onDoubleClick={onDoubleClick}>
        <table className="md-table">
          <thead>
            <tr>
              {header.map((cell, index) => (
                <th key={index}>{renderInline(cell, handlers, `th-${blockIndex}-${index}`)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {bodyRows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {header.map((_, cellIndex) => (
                  <td key={cellIndex}>
                    {renderInline(row[cellIndex] ?? "", handlers, `td-${blockIndex}-${rowIndex}-${cellIndex}`)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  const heading = first.match(/^(#{1,6})\s+(.*)$/);
  if (heading) {
    const level = heading[1].length;
    const content = renderInline(heading[2], handlers, `h-${blockIndex}`);
    const rest = lines.slice(1).join("\n");
    if (level === 1) return <h1 className="blk-h1" data-heading-index={blockIndex} onDoubleClick={onDoubleClick}>{content}</h1>;
    if (level === 2) return <h2 className="blk-h2" data-heading-index={blockIndex} onDoubleClick={onDoubleClick}>{content}</h2>;
    return <h3 className="blk-h3" data-heading-index={blockIndex} onDoubleClick={onDoubleClick}>{content}{rest && <span className="block-rest">{rest}</span>}</h3>;
  }
  if (first.trimStart().startsWith("```") || first.trimStart().startsWith("~~~")) {
    const langName = first.trim().slice(3).trim();
    const code = lines.slice(1, lines[lines.length - 1]?.trim().startsWith("```") ? -1 : undefined).join("\n");
    if (langName.toLowerCase() === "mermaid") {
      return <MermaidBlock block={block} code={code} lang={lang} onDoubleClick={onDoubleClick} />;
    }
    const languageOptions = Array.from(
      new Set([
        "text",
        "rust",
        "python",
        "javascript",
        "typescript",
        "json",
        "bash",
        "sql",
        "html",
        "css",
        "markdown",
        "yaml",
        "toml",
        ...(langName ? [langName] : []),
      ]),
    );
    return (
      <div className="code-block" onDoubleClick={onDoubleClick}>
        <div className="code-block-head">
          <select
            className="code-lang-select mono"
            value={langName}
            aria-label={tr(lang, "代码语言", "Code language")}
            onClick={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            onChange={(event) => {
              const nextLang = event.target.value;
              const fence = first.trimStart().startsWith("~~~") ? "~~~" : "```";
              onChangeBlock(`${fence}${nextLang}\n${code}\n${fence}`);
            }}
          >
            <option value="">{tr(lang, "纯文本", "Plain text")}</option>
            {languageOptions
              .filter((option) => option !== "")
              .map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
          </select>
          <button
            type="button"
            className="code-copy-btn"
            onClick={(event) => {
              event.stopPropagation();
              const pending = navigator.clipboard?.writeText(code);
              if (!pending) {
                onToast(tr(lang, "无法访问剪贴板", "Clipboard unavailable"), "error");
                return;
              }
              void pending.then(
                () => onToast(tr(lang, "代码已复制", "Code copied"), "success"),
                () => onToast(tr(lang, "无法访问剪贴板", "Clipboard unavailable"), "error"),
              );
            }}
            onDoubleClick={(event) => event.stopPropagation()}
          >
            {tr(lang, "复制", "Copy")}
          </button>
        </div>
        <pre><code>{code}</code></pre>
      </div>
    );
  }
  if (first.startsWith("> ")) {
    return (
      <blockquote className="blk-quote" onDoubleClick={onDoubleClick}>
        {lines.map((line, i) => (
          <p key={i}>{renderInline(line.replace(/^>\s?/, ""), handlers, `q-${blockIndex}-${i}`)}</p>
        ))}
      </blockquote>
    );
  }
  if (lines.some((line) => isTaskLine(line))) {
    const baseIndex = taskCountBefore(blocks, blockIndex);
    let taskOffset = 0;
    return (
      <div className="blk-tasks" onDoubleClick={onDoubleClick}>
        {lines.map((line, i) => {
          const task = isTaskLine(line);
          if (!task) {
            return <p key={i}>{renderInline(line, handlers, `t-${blockIndex}-${i}`)}</p>;
          }
          const taskIndex = baseIndex + taskOffset;
          taskOffset += 1;
          return (
            <label key={i} className={cn("task-line", task.checked && "done")}>
              <input
                type="checkbox"
                checked={task.checked}
                onChange={(e) => {
                  e.stopPropagation();
                  onToggleTask(taskIndex, e.target.checked);
                }}
                onClick={(e) => e.stopPropagation()}
              />
              <span>{renderInline(task.text, handlers, `t-${blockIndex}-${i}`)}</span>
            </label>
          );
        })}
      </div>
    );
  }
  if (/^\s*[-*+]\s+/.test(first) || /^\s*\d+\.\s+/.test(first)) {
    return (
      <ul className="blk-list" onDoubleClick={onDoubleClick}>
        {lines.map((line, i) => {
          const ordered = /^\s*\d+\.\s+/.test(line);
          const text = line.replace(/^\s*(?:[-*+]|\d+\.)\s+/, "");
          return (
            <li key={i} className={ordered ? "ordered" : undefined}>
              {renderInline(text, handlers, `l-${blockIndex}-${i}`)}
            </li>
          );
        })}
      </ul>
    );
  }
  return (
    <p className="blk-p" onDoubleClick={onDoubleClick}>
      {lines.map((line, i) => (
        <span key={i}>
          {renderInline(line, handlers, `p-${blockIndex}-${i}`)}
          {i < lines.length - 1 && <br />}
        </span>
      ))}
    </p>
  );
}

export function EditorEmpty({ lang }: { lang: Lang }) {
  return (
    <div className="editor-empty">
      <h2>{tr(lang, "选择一篇笔记开始编辑", "Choose a note to start editing")}</h2>
      <p>{tr(lang, "或者从搜索面板新建一篇。", "Or create a new note from the search palette.")}</p>
    </div>
  );
}

export { IconButton };
