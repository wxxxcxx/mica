import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  AtSign,
  ArrowUp,
  Bold,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  Eraser,
  Scissors,
  Sigma,
  Unlink,
  Clock,
  Code,
  Copy,
  FileCode2,
  FileText,
  Heading2,
  Highlighter,
  History,
  ImagePlus,
  Italic,
  Link,
  PanelRight,
  SlidersHorizontal,
  Strikethrough,
  Table2,
  Tag,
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
import { formatDate, formatDateTime, formatDisplay } from "@/lib/format";
import { cn } from "@/lib/utils";
import { AnchoredPortal, BodyPortal, IconButton, Modal } from "./ui";
import { Badge } from "./ui/badge";
import { Checkbox } from "./ui/checkbox";
import { SlashMenu, type SlashMenuPosition } from "./SlashMenu";
import { EmojiPicker } from "./EmojiPicker";
import { COVER_PRESETS, coverPresetOf, randomCoverPreset } from "@/lib/presets";
import { BlockToolContent, hasBlockTools } from "./BlockTools";
import { SourceEditor } from "./SourceEditor";
import { SimpleBlockEditor } from "./SimpleBlockEditor";
import { BlockShell, type BlockMenuEntry } from "./block-editor/BlockShell";
import {
  clearInlineFormat,
  foldKey,
  foldOccurrences,
  loadFolded,
  saveFolded,
} from "@/lib/blockOps";
import { TableBlockEditor } from "./TableBlockEditor";
const TiptapEditor = lazy(() =>
  import("./tiptap/TiptapEditor").then((mod) => ({ default: mod.TiptapEditor })),
);
import { scanGuard } from "./tiptap/guard";
import {
  SLASH_ITEMS,
  filterSlashItems,
  slashSkeleton,
  type SlashItemDef,
} from "@/lib/slash";
import {
  isTaskLine,
  renderInline,
  stripFrontmatter,
  taskCountBefore,
} from "@/lib/markdown";
import {
  indentLevel,
  insertBlocksPreserving,
  isStructuralKind,
  moveBlockPreserving,
  parseBlocks,
  parsePastedText,
  removeBlockLines,
  removeBlockSource,
  replaceBlockRange,
  type BlockKind,
  type EditorBlock,
} from "@/lib/blocks";
import type { SaveState } from "./Topbar";

type SelFormat = "bold" | "italic" | "strike" | "code" | "link" | "wikilink" | "highlight" | "math";
type SelectionMenu = {
  x: number;
  y: number;
  below: boolean;
  target: "simple" | "new";
  start: number;
  end: number;
  line?: number;
  text: string;
  active: Record<SelFormat, boolean>;
  linkUrl: string;
  linkAfterLen: number;
};

function detectSelActive(before: string, text: string, after: string): Record<SelFormat, boolean> {
  const inner = (open: string, close: string) =>
    text.length > open.length + close.length && text.startsWith(open) && text.endsWith(close);
  const bold = (before.endsWith("**") && after.startsWith("**")) || inner("**", "**");
  const wikilink = (before.endsWith("[[") && after.startsWith("]]")) || inner("[[", "]]");
  return {
    bold,
    italic:
      !bold &&
      ((before.endsWith("*") && !before.endsWith("**") && after.startsWith("*") && !after.startsWith("**")) ||
        (inner("*", "*") && !inner("**", "**"))),
    strike: (before.endsWith("~~") && after.startsWith("~~")) || inner("~~", "~~"),
    code: (before.endsWith("`") && !before.endsWith("```") && after.startsWith("`")) || inner("`", "`"),
    link: !wikilink && before.endsWith("[") && /^\]\([^)]*\)/.test(after),
    wikilink,
    highlight: (before.endsWith("==") && after.startsWith("==")) || inner("==", "=="),
    math:
      (before.endsWith("$") && !before.endsWith("$$") && after.startsWith("$") && !after.startsWith("$$")) ||
      (inner("$", "$") && !inner("$$", "$$")),
  };
}
type WikiCompletion = {
  start: number;
  end: number;
  query: string;
  embed: boolean;
  tagMode: boolean;
  x: number;
  y: number;
  target: "source" | "block" | "new" | "simple";
  line?: number;
};

type SimpleKind = "paragraph" | "heading" | "quote" | "list" | "todo";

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

type SimpleInitialFocus = { line?: number; offset?: number };

type SimpleInsertRequest = {
  text: string;
  start: number;
  end: number;
  line?: number;
  seq: number;
  selectStart?: number;
  selectEnd?: number;
};

type SavedSnapshot = {
  title: string;
  icon: string;
  cover: string;
  tags: string[];
  aliases: string[];
  body: string;
  hash: string;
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
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  moved: boolean;
};

type BlockMenuContext = {
  index: number;
  /** Selected text captured when the menu opened; null = whole block. */
  text: string | null;
  simple?: { line?: number; start: number; end: number };
  source?: { start: number; end: number };
};

function snapshotFromNote(note: NoteDetail): SavedSnapshot {
  return {
    title: note.title,
    icon: note.icon ?? "",
    cover: note.cover ?? "",
    tags: [...note.tags],
    aliases: [...(note.aliases ?? [])],
    body: stripFrontmatter(note.content),
    hash: note.content_hash ?? "",
  };
}

function normalizeSourceDraft(value: string): string {
  return value.replace(/\r\n/g, "\n").replace(/\n+$/, "");
}

function mergeSourceDraft(
  body: string,
  blocks: EditorBlock[],
  sourceEditingBlock: number | null,
  sourceDraft: string,
): string {
  if (sourceEditingBlock === null) return body;
  const meta = blocks[sourceEditingBlock];
  if (!meta) return body;
  const draft = normalizeSourceDraft(sourceDraft);
  return draft.trim() === ""
    ? removeBlockSource(body, meta)
    : replaceBlockRange(body, meta, draft);
}

function toggleTaskInBody(body: string, index: number, checked: boolean): string {
  let taskIndex = 0;
  const lines = body.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i].match(/^(\s*[-*+]\s+\[)([ xX])(\])/);
    if (!match) continue;
    if (taskIndex === index) {
      lines[i] = `${match[1]}${checked ? "x" : " "}${match[3]}${lines[i].slice(match[0].length)}`;
      return lines.join("\n");
    }
    taskIndex += 1;
  }
  return body;
}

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
  { id: "code", zh: "代码块", en: "Code block" },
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
  onRegisterFlush,
  rightOpen,
  onToggleRight,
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
  onRegisterFlush?: (flush: (() => Promise<boolean>) | null) => void;
  rightOpen?: boolean;
  onToggleRight?: () => void;
}) {
  const initialBody = stripFrontmatter(note.content);
  const [title, setTitle] = useState(note.title);
  const [icon, setIcon] = useState(note.icon ?? "");
  const [cover, setCover] = useState(note.cover ?? "");
  const [tags, setTags] = useState<string[]>(note.tags);
  const [aliases, setAliases] = useState<string[]>(note.aliases ?? []);
  const [tagInput, setTagInput] = useState("");
  const [coverEditOpen, setCoverEditOpen] = useState(false);
  const [iconEditOpen, setIconEditOpen] = useState(false);
  const [coverDraft, setCoverDraft] = useState("");
  const [aliasInput, setAliasInput] = useState("");
  const [body, setBody] = useState(initialBody);
  const [baseline, setBaseline] = useState<SavedSnapshot>(() => snapshotFromNote(note));
  const [sourceMode, setSourceMode] = useState(false);
  // ADR 0019 guard: bodies with constructs Tiptap would corrupt open in
  // source mode until the user explicitly opts into block editing.
  const [guardOverride, setGuardOverride] = useState(false);
  // Guard decision is frozen at note load: rescanning the baseline
  // after every autosave would flip the editor into/out of source mode
  // mid-edit when the user types (or removes) a guarded construct.
  const [guardSnapshot, setGuardSnapshot] = useState(() => ({
    path: note.path,
    hits: scanGuard(initialBody),
  }));
  // Dual-run: the legacy source-fragment editor stays available until the
  // migration gates (docs/design/tiptap-migration.md §7) pass.
  const [legacyEditor, setLegacyEditor] = useState(
    () => typeof window !== "undefined" && window.localStorage.getItem("mica:legacy-editor") === "1",
  );
  const [editingBlock, setEditingBlock] = useState<number | null>(null);
  const [simpleSessionKey, setSimpleSessionKey] = useState(0);
  const [simpleInitialFocus, setSimpleInitialFocus] = useState<SimpleInitialFocus | null>(null);
  const [simpleInsertRequest, setSimpleInsertRequest] = useState<SimpleInsertRequest | null>(null);
  const [sourceEditingBlock, setSourceEditingBlock] = useState<number | null>(null);
  const [sourceDraft, setSourceDraft] = useState("");
  const [sourceSelection, setSourceSelection] = useState<{ start: number; end: number } | null>(null);
  const [sourceSessionKey, setSourceSessionKey] = useState(0);
  const [sourceInsertRequest, setSourceInsertRequest] = useState<{ text?: string; action?: "tab"; seq: number } | null>(null);
  const [symbolBarBottom, setSymbolBarBottom] = useState(0);
  const [newBlockAt, setNewBlockAt] = useState<number | null>(null);
  const [newBlock, setNewBlock] = useState("");
  const [blockMenu, setBlockMenu] = useState<number | null>(null);
  const [slashMenu, setSlashMenu] = useState<SlashState | null>(null);
  const [slashPos, setSlashPos] = useState<SlashMenuPosition | null>(null);
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
  const [draggingBlock, setDraggingBlock] = useState<number | null>(null);
  const [dropIndicator, setDropIndicator] = useState<DropIndicator | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [conflict, setConflict] = useState(false);
  const [errorNonce, setErrorNonce] = useState(0);
  const [selectionMenu, setSelectionMenu] = useState<SelectionMenu | null>(null);
  const [selLinkMode, setSelLinkMode] = useState(false);
  // sel-out exit: keep the last toolbar mounted briefly while it fades.
  const [selClosing, setSelClosing] = useState<{ menu: SelectionMenu; linkMode: boolean } | null>(null);
  const selLastRef = useRef<{ menu: SelectionMenu; linkMode: boolean } | null>(null);
  useEffect(() => {
    if (selectionMenu) {
      selLastRef.current = { menu: selectionMenu, linkMode: selLinkMode };
      setSelClosing(null);
      return;
    }
    if (!selLastRef.current || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    setSelClosing(selLastRef.current);
    const timer = window.setTimeout(() => {
      selLastRef.current = null;
      setSelClosing(null);
    }, 160);
    return () => window.clearTimeout(timer);
  }, [selectionMenu, selLinkMode]);
  const selRender = selectionMenu ?? selClosing?.menu ?? null;
  const selRenderLink = selectionMenu ? selLinkMode : (selClosing?.linkMode ?? false);
  const [selLinkUrl, setSelLinkUrl] = useState("");
  const selMenuRef = useRef<SelectionMenu | null>(null);
  selMenuRef.current = selectionMenu;
  const selLinkModeRef = useRef(false);
  selLinkModeRef.current = selLinkMode;
  const selEditableRef = useRef<HTMLElement | null>(null);
  const [completion, setCompletion] = useState<WikiCompletion | null>(null);
  const sourceRef = useRef<HTMLTextAreaElement>(null);
  const titleInputRef = useRef<HTMLTextAreaElement>(null);
  const newBlockRef = useRef<HTMLTextAreaElement>(null);
  const slashAnchorElRef = useRef<HTMLElement | null>(null);
  const bodyRef = useRef(body);
  const baselineRef = useRef(baseline);
  baselineRef.current = baseline;
  const titleRef = useRef(title);
  const iconRef = useRef(icon);
  const coverRef = useRef(cover);
  const tagsRef = useRef(tags);
  const aliasesRef = useRef(aliases);
  const sourceDraftRef = useRef(sourceDraft);
  const sourceEditingBlockRef = useRef<number | null>(sourceEditingBlock);
  const notePathRef = useRef(note.path);
  const conflictRef = useRef(conflict);
  const loadedPathRef = useRef<string | null>(null);
  const ownSavedHashRef = useRef<string | null>(null);
  const savingRef = useRef(false);
  const savePromiseRef = useRef<Promise<boolean> | null>(null);
  const pendingSaveRef = useRef(false);
  const pendingOverwriteRef = useRef(false);
  const retryDelayRef = useRef(1000);
  const inFlightHashRef = useRef<string | null>(null);
  const inFlightPayloadRef = useRef<string | null>(null);
  const keepalivePayloadRef = useRef<string | null>(null);
  const flushRef = useRef<() => Promise<boolean>>(async () => true);
  const computeDirtyRef = useRef<() => boolean>(() => false);
  const sendKeepaliveRef = useRef<() => void>(() => undefined);
  const editingBlockRef = useRef<number | null>(editingBlock);
  const simpleSessionRef = useRef(simpleSessionKey);
  const undoStackRef = useRef<string[]>([]);
  const redoStackRef = useRef<string[]>([]);
  const sessionBeforeRef = useRef<string | null>(null);
  const sourceSessionBeforeRef = useRef<string | null>(null);
  const sourceInsertSeqRef = useRef(0);
  const activeSourceRef = useRef<HTMLTextAreaElement | null>(null);
  const simpleInsertSeqRef = useRef(0);
  const editorScrollRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ fromIndex: number; startY: number; moved: boolean; lastX: number; lastY: number; copy: boolean } | null>(null);
  const menuContextRef = useRef<BlockMenuContext | null>(null);
  const dropRef = useRef<DropIndicator | null>(null);
  const suppressBlockClick = useRef(false);
  const [propsOpen, setPropsOpen] = useState(() =>
    typeof window === "undefined" ? true : !window.matchMedia("(max-width: 767px)").matches,
  );
  const [isNarrow, setIsNarrow] = useState(() =>
    typeof window === "undefined" ? false : window.matchMedia("(max-width: 1024px)").matches,
  );
  const [isPhone, setIsPhone] = useState(() =>
    typeof window === "undefined" ? false : window.matchMedia("(max-width: 767px)").matches,
  );
  const [selectedBlock, setSelectedBlock] = useState<number | null>(null);
  const [selectedRange, setSelectedRange] = useState<{ anchor: number; focus: number } | null>(null);
  const [folded, setFolded] = useState<Set<string>>(() => loadFolded(note.path));
  useEffect(() => {
    setFolded(loadFolded(note.path));
    setSelectedBlock(null);
    setSelectedRange(null);
  }, [note.path]);
  function toggleFold(key: string) {
    setFolded((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      saveFolded(note.path, next);
      return next;
    });
  }
  const [actionConvertOpen, setActionConvertOpen] = useState(false);
  const [touchDrag, setTouchDrag] = useState<{ fromIndex: number; x: number; y: number } | null>(null);
  const touchStartRef = useRef<TouchStart | null>(null);
  const touchDragRef = useRef<TouchDragState | null>(null);
  const touchTimerRef = useRef<number | null>(null);

  const parsedBlocks = useMemo(() => parseBlocks(body), [body]);
  const blocks = useMemo(() => parsedBlocks.map((block) => block.source), [parsedBlocks]);
  bodyRef.current = body;
  titleRef.current = title;
  iconRef.current = icon;
  coverRef.current = cover;
  tagsRef.current = tags;
  aliasesRef.current = aliases;
  sourceDraftRef.current = sourceDraft;
  sourceEditingBlockRef.current = sourceEditingBlock;
  notePathRef.current = note.path;
  conflictRef.current = conflict;
  editingBlockRef.current = editingBlock;
  simpleSessionRef.current = simpleSessionKey;
  const slashItems = useMemo(
    () => filterSlashItems(slashMenu?.query ?? "", lang),
    [slashMenu?.query, lang],
  );
  const mergedBody = useMemo(
    () => mergeSourceDraft(body, parsedBlocks, sourceEditingBlock, sourceDraft),
    [body, parsedBlocks, sourceEditingBlock, sourceDraft],
  );
  const dirty =
    (title.trim() || baseline.title) !== baseline.title ||
    icon.trim() !== baseline.icon ||
    cover.trim() !== baseline.cover ||
    JSON.stringify(tags) !== JSON.stringify(baseline.tags) ||
    JSON.stringify(aliases) !== JSON.stringify(baseline.aliases) ||
    mergedBody !== baseline.body;

  const guardHits = guardSnapshot.hits;
  const guarded = guardHits.length > 0 && !guardOverride;
  const effectiveSource = sourceMode || guarded;

  function setBaselineSnapshot(next: SavedSnapshot) {
    baselineRef.current = next;
    setBaseline(next);
  }

  useEffect(() => {
    if (
      note.path === loadedPathRef.current &&
      (note.content_hash ?? "") === ownSavedHashRef.current
    ) {
      return;
    }
    const snapshot = snapshotFromNote(note);
    loadedPathRef.current = note.path;
    ownSavedHashRef.current = null;
    setBaselineSnapshot(snapshot);
    titleRef.current = snapshot.title;
    iconRef.current = snapshot.icon;
    coverRef.current = snapshot.cover;
    tagsRef.current = snapshot.tags;
    aliasesRef.current = snapshot.aliases;
    bodyRef.current = snapshot.body;
    sourceDraftRef.current = "";
    sourceEditingBlockRef.current = null;
    setTitle(snapshot.title);
    setIcon(snapshot.icon);
    setCover(snapshot.cover);
    setTags(snapshot.tags);
    setAliases(snapshot.aliases);
    setBody(snapshot.body);
    setEditingBlock(null);
    setSourceEditingBlock(null);
    setSourceDraft("");
    setSourceSelection(null);
    setNewBlockAt(null);
    setNewBlock("");
    setBlockMenu(null);
    setSlashMenu(null);
    setCompletion(null);
    undoStackRef.current = [];
    redoStackRef.current = [];
    sessionBeforeRef.current = null;
    sourceSessionBeforeRef.current = null;
    setSelectedBlock(null);
    setActionConvertOpen(false);
    setTouchDrag(null);
    touchDragRef.current = null;
    touchStartRef.current = null;
    setConflict(false);
    setGuardOverride(false);
    setGuardSnapshot({ path: note.path, hits: scanGuard(snapshot.body) });
    setSaveState("saved");
    retryDelayRef.current = 1000;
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
    if (isPhone) setPropsOpen(false);
  }, [isPhone]);

  useEffect(() => {
    const el = titleInputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [title]);

  useEffect(() => {
    const isEditorField = (el: Element | null) => {
      if (!el || !el.closest(".editor-view")) return false;
      if (el.closest(".modal-overlay, .cmd-overlay")) return false;
      if (el.closest(".sel-toolbar")) return el.matches("input");
      if (el.closest(".page-icon-input, .props, .page-actions, .cover-edit, .editor-toolbar, .editor-mobile-toolbar")) return false;
      if (el.matches(".title-input, .simple-editable, .blk-src-ta, .source-editor, .mica-table-cell")) return true;
      return Boolean(el.closest(".new-block-editor") && el.matches("textarea"));
    };
    let timer: number | null = null;
    const sync = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        document.body.classList.toggle("editing", isEditorField(document.activeElement));
      }, 0);
    };
    document.addEventListener("focusin", sync);
    document.addEventListener("focusout", sync);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      document.removeEventListener("focusin", sync);
      document.removeEventListener("focusout", sync);
      document.body.classList.remove("editing");
    };
  }, []);

  useEffect(() => {
    if (!isNarrow || (sourceEditingBlock === null && !sourceMode)) return;
    const update = () => {
      const viewport = window.visualViewport;
      const inset = viewport
        ? Math.max(0, window.innerHeight - (viewport.offsetTop + viewport.height))
        : 0;
      setSymbolBarBottom(isPhone ? (inset > 40 ? inset : 58) : inset);
    };
    update();
    window.addEventListener("resize", update);
    window.visualViewport?.addEventListener("resize", update);
    window.visualViewport?.addEventListener("scroll", update);
    return () => {
      window.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("scroll", update);
    };
  }, [isNarrow, isPhone, sourceEditingBlock, sourceMode]);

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
    if (savingRef.current) return;
    if (!dirty) setSaveState("saved");
    else setSaveState((current) => (current === "error" ? "error" : "dirty"));
  }, [dirty]);

  useEffect(() => {
    onSaveStateChange(saveState);
  }, [saveState, onSaveStateChange]);

  function pushUndo(previous: string) {
    if (previous === bodyRef.current) return;
    const stack = undoStackRef.current;
    if (stack[stack.length - 1] === previous) return;
    stack.push(previous);
    if (stack.length > 100) stack.shift();
    redoStackRef.current = [];
  }

  function applyDiscreteBody(next: string) {
    const previous = bodyRef.current;
    if (previous === next) return;
    pushUndo(previous);
    bodyRef.current = next;
    setBody(next);
  }

  function applyLiveBody(next: string) {
    if (sessionBeforeRef.current === null) sessionBeforeRef.current = bodyRef.current;
    bodyRef.current = next;
    setBody(next);
  }

  function finishSimpleSession() {
    const before = sessionBeforeRef.current;
    sessionBeforeRef.current = null;
    if (before !== null && before !== bodyRef.current) {
      pushUndo(before);
    }
  }

  function undoEdit() {
    commitPendingSourceDraft();
    finishSimpleSession();
    const previous = undoStackRef.current.pop();
    if (!previous) {
      onToast(tr(lang, "没有可撤销的操作", "Nothing to undo"), "info");
      return;
    }
    redoStackRef.current.push(bodyRef.current);
    bodyRef.current = previous;
    setBody(previous);
    setEditingBlock(null);
    setSourceEditingBlock(null);
    setNewBlockAt(null);
    setSlashMenu(null);
    setCompletion(null);
  }

  function redoEdit() {
    commitPendingSourceDraft();
    const next = redoStackRef.current.pop();
    if (!next) {
      onToast(tr(lang, "没有可重做的操作", "Nothing to redo"), "info");
      return;
    }
    undoStackRef.current.push(bodyRef.current);
    bodyRef.current = next;
    setBody(next);
    setEditingBlock(null);
    setSourceEditingBlock(null);
    setNewBlockAt(null);
    setSlashMenu(null);
    setCompletion(null);
  }

  useEffect(() => {
    const onToggleSource = () => {
      commitPendingSourceDraft();
      setSourceMode((value) => {
        const next = !value;
        if (next) {
          finishSimpleSession();
          setEditingBlock(null);
          setSourceEditingBlock(null);
          setNewBlockAt(null);
          setSelectedBlock(null);
          setActionConvertOpen(false);
          closeSlash();
        }
        return next;
      });
    };
    window.addEventListener("mica:toggle-source", onToggleSource);
    return () => window.removeEventListener("mica:toggle-source", onToggleSource);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function currentEffectiveBody() {
    const currentBody = bodyRef.current;
    const index = sourceEditingBlockRef.current;
    if (index === null) return currentBody;
    const meta = parseBlocks(currentBody)[index];
    if (!meta) return currentBody;
    const draft = normalizeSourceDraft(sourceDraftRef.current);
    return draft.trim() === ""
      ? removeBlockSource(currentBody, meta)
      : replaceBlockRange(currentBody, meta, draft);
  }

  function computeDirty() {
    const base = baselineRef.current;
    const titleNow = titleRef.current.trim();
    return (
      (titleNow || base.title) !== base.title ||
      iconRef.current.trim() !== base.icon ||
      coverRef.current.trim() !== base.cover ||
      JSON.stringify(tagsRef.current) !== JSON.stringify(base.tags) ||
      JSON.stringify(aliasesRef.current) !== JSON.stringify(base.aliases) ||
      currentEffectiveBody() !== base.body
    );
  }

  function buildSavePayload(overwrite: boolean) {
    const base = baselineRef.current;
    const titleNow = titleRef.current;
    const iconNow = iconRef.current;
    const coverNow = coverRef.current;
    const tagsNow = tagsRef.current;
    const aliasesNow = aliasesRef.current;
    const effectiveBody = currentEffectiveBody();
    const frontmatter: Record<string, unknown> = {};
    if (titleNow.trim() && titleNow.trim() !== base.title) frontmatter.title = titleNow.trim();
    const addedTags = tagsNow.filter((tag) => !base.tags.includes(tag));
    const removedTags = base.tags.filter((tag) => !tagsNow.includes(tag));
    if (addedTags.length) frontmatter.add_tags = addedTags;
    if (removedTags.length) frontmatter.remove_tags = removedTags;
    const addedAliases = aliasesNow.filter((alias) => !base.aliases.includes(alias));
    const removedAliases = base.aliases.filter((alias) => !aliasesNow.includes(alias));
    if (addedAliases.length) frontmatter.add_aliases = addedAliases;
    if (removedAliases.length) frontmatter.remove_aliases = removedAliases;
    if (coverNow.trim() !== base.cover) frontmatter.cover = coverNow.trim() ? coverNow.trim() : null;
    if (iconNow.trim() !== base.icon) frontmatter.icon = iconNow.trim() ? iconNow.trim() : null;
    const payload: {
      frontmatter?: Record<string, unknown>;
      body?: string;
      expected_hash?: string;
    } = {};
    if (Object.keys(frontmatter).length > 0) payload.frontmatter = frontmatter;
    if (effectiveBody !== base.body) payload.body = effectiveBody;
    if (!overwrite && base.hash) payload.expected_hash = base.hash;
    if (!payload.frontmatter && payload.body === undefined) return null;
    return payload;
  }

  function sendKeepaliveSave() {
    if (!computeDirtyRef.current() || conflictRef.current) return;
    const payload = buildSavePayload(false);
    if (!payload) return;
    const body = JSON.stringify(payload);
    // The in-flight save already carries exactly this payload (and is
    // itself keepalive); a newer payload must still go out on pagehide
    // even while a save is in flight, or the last edits are lost.
    if (savingRef.current && inFlightPayloadRef.current === body) return;
    if (new Blob([body]).size > 60000) return;
    const path = notePathRef.current;
    keepalivePayloadRef.current = body;
    void fetch(`/api/note/${encodePath(path)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body,
      keepalive: true,
    }).catch(() => undefined);
  }

  async function saveOnce(overwrite: boolean): Promise<boolean> {
    const payload = buildSavePayload(overwrite);
    if (!payload) {
      setSaveState(computeDirty() ? "dirty" : "saved");
      return true;
    }
    // Capture the path with the payload: if the user switches notes
    // while this save is in flight, the response belongs to the old
    // note and must not overwrite the new note's baseline/state.
    const path = notePathRef.current;
    const payloadJson = JSON.stringify(payload);
    setSaveState("saving");
    inFlightHashRef.current = baselineRef.current.hash;
    inFlightPayloadRef.current = payloadJson;
    try {
      const updated = await apiClient.patchNote(path, payload, {
        keepalive: new Blob([payloadJson]).size <= 60000,
      });
      if (notePathRef.current !== path) return true;
      ownSavedHashRef.current = updated.content_hash ?? "";
      setBaselineSnapshot(snapshotFromNote(updated));
      onSaved(updated);
      setConflict(false);
      retryDelayRef.current = 1000;
      setSaveState(computeDirty() ? "dirty" : "saved");
      onToast(tr(lang, "已保存", "Saved"), "success");
      return true;
    } catch (err) {
      if (notePathRef.current !== path) return true;
      // A newer keepalive payload already superseded this save on
      // pagehide; its CAS win makes this 409 expected, not a conflict.
      if (
        err instanceof ApiError &&
        err.status === 409 &&
        keepalivePayloadRef.current !== null &&
        keepalivePayloadRef.current !== payloadJson
      ) {
        return true;
      }
      if (err instanceof ApiError && err.status === 409) {
        setConflict(true);
        setSaveState("error");
      } else {
        setSaveState("error");
        retryDelayRef.current = Math.min(retryDelayRef.current * 2, 30000);
        setErrorNonce((value) => value + 1);
        onToast(err instanceof Error ? err.message : tr(lang, "保存失败", "Save failed"), "error");
      }
      return false;
    } finally {
      inFlightHashRef.current = null;
      if (inFlightPayloadRef.current === payloadJson) inFlightPayloadRef.current = null;
      // The superseding-keepalive exemption only applies to the save
      // that was in flight when it was sent.
      keepalivePayloadRef.current = null;
    }
  }

  async function save(overwrite = false): Promise<boolean> {
    if (savingRef.current && savePromiseRef.current) {
      pendingSaveRef.current = true;
      if (overwrite) pendingOverwriteRef.current = true;
      return savePromiseRef.current;
    }
    savingRef.current = true;
    const promise = (async () => {
      let ok = await saveOnce(overwrite);
      while (ok && pendingSaveRef.current && computeDirty()) {
        const nextOverwrite = pendingOverwriteRef.current;
        pendingSaveRef.current = false;
        pendingOverwriteRef.current = false;
        ok = await saveOnce(nextOverwrite);
      }
      pendingSaveRef.current = false;
      pendingOverwriteRef.current = false;
      return ok;
    })().finally(() => {
      savingRef.current = false;
      savePromiseRef.current = null;
    });
    savePromiseRef.current = promise;
    return promise;
  }

  async function flush(): Promise<boolean> {
    if (savingRef.current && savePromiseRef.current) {
      const ok = await savePromiseRef.current;
      if (!ok) return false;
    }
    for (let attempt = 0; attempt < 5; attempt += 1) {
      if (!computeDirty()) return true;
      if (conflictRef.current) return false;
      const ok = await save();
      if (!ok) return false;
    }
    return !computeDirty();
  }

  flushRef.current = flush;
  computeDirtyRef.current = computeDirty;
  sendKeepaliveRef.current = sendKeepaliveSave;

  useEffect(() => {
    onRegisterFlush?.(() => flushRef.current());
    return () => onRegisterFlush?.(null);
  }, [onRegisterFlush]);

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!computeDirtyRef.current()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    const onPageHide = () => {
      sendKeepaliveRef.current();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, []);

  useEffect(() => {
    return () => {
      void flushRef.current();
    };
  }, []);

  useEffect(() => {
    if (!dirty || conflict) return;
    if (savingRef.current) return;
    const delay = saveState === "error" ? retryDelayRef.current : 1600;
    const timer = window.setTimeout(() => {
      void save();
    }, delay);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    dirty,
    title,
    tags,
    aliases,
    cover,
    icon,
    body,
    sourceDraft,
    sourceEditingBlock,
    baseline,
    saveState,
    conflict,
    errorNonce,
  ]);

  async function toggleTask(index: number, checked: boolean) {
    const ok = await flush();
    if (!ok) return;
    commitPendingSourceDraft();
    const base = baselineRef.current;
    const bodyBefore = bodyRef.current;
    const path = notePathRef.current;
    try {
      const updated = await apiClient.patchNote(path, {
        toggle_task: { index, checked },
        expected_hash: base.hash,
      });
      if (notePathRef.current !== path) return;
      const updatedBody = stripFrontmatter(updated.content);
      const localBody = bodyRef.current;
      const nextLocal = localBody === bodyBefore ? updatedBody : toggleTaskInBody(localBody, index, checked);
      if (nextLocal !== localBody) {
        bodyRef.current = nextLocal;
        setBody(nextLocal);
      }
      ownSavedHashRef.current = updated.content_hash ?? "";
      setBaselineSnapshot(snapshotFromNote(updated));
      onSaved(updated);
      setConflict(false);
      setSaveState(computeDirty() ? "dirty" : "saved");
      onToast(
        tr(lang, checked ? "已勾选待办" : "已取消勾选", checked ? "Task checked" : "Task unchecked"),
        "success",
      );
    } catch (err) {
      if (notePathRef.current !== path) return;
      if (err instanceof ApiError && err.status === 409) {
        setConflict(true);
        setSaveState("error");
      } else {
        onToast(err instanceof Error ? err.message : tr(lang, "待办更新失败", "Task update failed"), "error");
      }
    }
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const editingText =
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "INPUT" ||
        Boolean(target?.closest?.(".blk-src-ta, .source-editor, .simple-editable, .mica-table-cell"));
      if (matchesShortcut(event, prefs.shortcuts.save)) {
        event.preventDefault();
        void save();
        return;
      }
      if (matchesShortcut(event, prefs.shortcuts.markdownSource)) {
        event.preventDefault();
        commitPendingSourceDraft();
        setSourceMode((v) => {
          const next = !v;
          if (next) {
            finishSimpleSession();
            setEditingBlock(null);
            setSourceEditingBlock(null);
            setNewBlockAt(null);
            closeSlash();
          }
          return next;
        });
        return;
      }
      const key = event.key.toLowerCase();
      const isUndo = (event.metaKey || event.ctrlKey) && !event.altKey && key === "z" && !event.shiftKey;
      const isRedo =
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        ((key === "z" && event.shiftKey) || key === "y");
      if (!isUndo && !isRedo) return;
      if (target?.closest?.(".modal-overlay, .cmd-overlay")) return;
      if (target?.tagName === "TEXTAREA" || target?.tagName === "INPUT") return;
      if (target?.closest?.(".simple-editable, .mica-table-cell")) {
        event.preventDefault();
        if (isUndo) undoEdit();
        else redoEdit();
        return;
      }
      if (editingText) return;
      event.preventDefault();
      if (isUndo) undoEdit();
      else redoEdit();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const closeSlash = useCallback(() => {
    setSlashMenu(null);
    setSlashPos(null);
    slashAnchorElRef.current = null;
  }, []);

  const openSlash = useCallback(
    (anchor: "new" | "block", query: string, blockIndex = -1, anchorEl?: HTMLElement | null) => {
      setCompletion(null);
      setSelectionMenu(null);
      if (anchorEl) slashAnchorElRef.current = anchorEl;
      setSlashMenu({ anchor, blockIndex, query, selected: 0 });
    },
    [],
  );

  const updateSlashPosition = useCallback(() => {
    if (!slashMenu) {
      setSlashPos(null);
      return;
    }
    const element =
      slashAnchorElRef.current ?? (slashMenu.anchor === "new" ? newBlockRef.current : null);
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
    if (focusRequest.target !== "new") {
      setFocusRequest(null);
      return;
    }
    const textarea = newBlockRef.current;
    if (!textarea) return;
    textarea.focus();
    const max = textarea.value.length;
    const start = Math.min(focusRequest.start, max);
    const end = Math.min(focusRequest.end, max);
    textarea.setSelectionRange(start, end);
    if (focusRequest.completion) {
      openCompletionForTextarea("new", textarea);
    }
    setFocusRequest(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRequest, newBlockAt]);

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
      const parsed = parseBlocks(bodyRef.current);
      if (drag.copy) {
        const insertPos = indicator.position === "before" ? indicator.index : indicator.index + 1;
        if (!parsed[from]) return;
        applyDiscreteBody(insertBlocksPreserving(bodyRef.current, parsed, insertPos, [parsed[from].source]));
        setEditingBlock(null);
        onToast(tr(lang, "块已复制", "Block duplicated"), "success");
        return;
      }
      let target = indicator.position === "before" ? indicator.index : indicator.index + 1;
      if (from < target) target -= 1;
      if (target === from) return;
      applyDiscreteBody(moveBlockPreserving(bodyRef.current, parsed, from, target));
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
        "button, a, input, label, textarea, select, summary, [contenteditable='true'], .wikilink, .inline-tag",
      ),
    );
  }

  function clearBlockSelection() {
    setSelectedBlock(null);
    setSelectedRange(null);
    setActionConvertOpen(false);
  }

  function selectBlock(index: number, extend = false) {
    setSelectedBlock(index);
    setSelectedRange((current) =>
      extend && current ? { anchor: current.anchor, focus: index } : { anchor: index, focus: index },
    );
    requestAnimationFrame(() => {
      editorScrollRef.current
        ?.querySelector<HTMLElement>(`[data-block-row="${index}"]`)
        ?.focus({ preventScroll: true });
    });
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

  function simpleKindOf(kind: BlockKind): SimpleKind | null {
    if (kind === "heading") return "heading";
    if (kind === "quote") return "quote";
    if (kind === "list") return "list";
    if (kind === "todo") return "todo";
    if (kind === "paragraph") return "paragraph";
    return null;
  }

  function simpleEndFocus(meta: EditorBlock): SimpleInitialFocus {
    if (meta.kind === "list" || meta.kind === "todo") {
      const lines = meta.source.split("\n");
      const last = lines[lines.length - 1] ?? "";
      const text = last.replace(/^\s*(?:[-*+]|\d+\.)\s+(?:\[[ xX]\]\s+)?/, "");
      return { line: Math.max(0, lines.length - 1), offset: text.length };
    }
    if (meta.kind === "heading") {
      const plain = meta.source.split("\n");
      const first = (plain[0] ?? "").replace(/^#{1,6}\s+/, "");
      const rest = plain.slice(1).join("\n");
      return { offset: `${first}${rest}`.length };
    }
    if (meta.kind === "quote") {
      const plain = meta.source
        .split("\n")
        .map((line) => line.replace(/^\s*>\s?/, ""))
        .join("\n");
      return { offset: plain.length };
    }
    return { offset: meta.source.length };
  }

  function enterSimpleEdit(index: number, focus?: SimpleInitialFocus | null) {
    commitPendingSourceDraft();
    const meta = parseBlocks(bodyRef.current)[index] ?? parsedBlocks[index];
    if (!meta || !simpleKindOf(meta.kind)) return;
    setSelectedBlock(null);
    setActionConvertOpen(false);
    setSourceEditingBlock(null);
    setEditingBlock(index);
    setSimpleSessionKey((value) => value + 1);
    setSimpleInitialFocus(focus ?? null);
    setSimpleInsertRequest(null);
    closeSlash();
    setCompletion(null);
    setSelectionMenu(null);
  }

  function enterSourceEdit(index: number, selection?: { start: number; end: number } | null) {
    commitPendingSourceDraft();
    const meta = parseBlocks(bodyRef.current)[index] ?? parsedBlocks[index];
    if (!meta) return;
    finishSimpleSession();
    setSelectedBlock(null);
    setActionConvertOpen(false);
    setEditingBlock(null);
    setSourceEditingBlock(index);
    sourceEditingBlockRef.current = index;
    setSourceDraft(meta.source);
    sourceDraftRef.current = meta.source;
    setSourceSelection(selection ?? null);
    setSourceInsertRequest(null);
    sourceSessionBeforeRef.current = bodyRef.current;
    setSourceSessionKey((value) => value + 1);
    closeSlash();
    setCompletion(null);
    setSelectionMenu(null);
  }

  function enterBlockEdit(index: number) {
    const meta = parsedBlocks[index];
    if (!meta) return;
    // Table cells and tool blocks (code/image/callout/math/link card)
    // edit in place; generic click-to-edit must not hijack them.
    if (meta.kind === "table" || hasBlockTools(meta.source)) return;
    if (isStructuralKind(meta.kind)) enterSourceEdit(index);
    else if (simpleKindOf(meta.kind)) enterSimpleEdit(index);
  }

  function handleBlockClick(event: React.MouseEvent, index: number) {
    if (editingBlock !== null || sourceEditingBlock !== null) return;
    if (suppressBlockClick.current) return;
    if (isInteractiveTarget(event.target)) return;
    if (isNarrow) {
      if (parsedBlocks[index]?.kind === "table") {
        setSelectedBlock(null); // tap edits the cell directly
        return;
      }
      if (selectedBlock === index) enterBlockEdit(index);
      else selectBlockForMobile(index);
      return;
    }
    const meta = parsedBlocks[index];
    if (!meta) return;
    // Table cells and tool blocks (code/image/callout/math/link card)
    // edit in place; generic click-to-edit must not hijack them.
    if (meta.kind === "table" || hasBlockTools(meta.source)) return;
    if (isStructuralKind(meta.kind)) enterSourceEdit(index);
    else if (simpleKindOf(meta.kind)) enterSimpleEdit(index);
  }

  function handleSimpleChangeSource(index: number, source: string) {
    const meta = parsedBlocks[index];
    if (!meta) return;
    const next = replaceBlockRange(bodyRef.current, meta, source);
    applyLiveBody(next);
  }

  function handleTableChange(
    index: number,
    source: string,
    options?: { discrete?: boolean },
  ) {
    const meta = parseBlocks(bodyRef.current)[index] ?? parsedBlocks[index];
    if (!meta) return;
    const next = replaceBlockRange(bodyRef.current, meta, source);
    if (options?.discrete) {
      finishSimpleSession();
      applyDiscreteBody(next);
    } else {
      applyLiveBody(next);
    }
  }

  function handleTableSessionStart() {
    finishSimpleSession();
    sessionBeforeRef.current = bodyRef.current;
  }

  function handleTableSessionEnd() {
    finishSimpleSession();
  }

  function focusTableCell(index: number) {
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const cell = document.querySelector<HTMLElement>(
          `[data-block-row="${index}"] .mica-table-cell`,
        );
        if (!cell) return;
        cell.focus();
        const selection = window.getSelection();
        if (selection) {
          const range = document.createRange();
          range.selectNodeContents(cell);
          selection.removeAllRanges();
          selection.addRange(range);
        }
      });
    });
  }

  function insertTableBlock(insertPos: number, content: string) {
    insertBlockAt(insertPos, content);
    setEditingBlock(null);
    setSourceEditingBlock(null);
    sourceEditingBlockRef.current = null;
    setNewBlock("");
    setNewBlockAt(null);
    focusTableCell(insertPos);
  }

  function finishSimpleEdit() {
    finishSimpleSession();
    setEditingBlock(null);
    setSimpleInitialFocus(null);
    setSimpleInsertRequest(null);
    closeSlash();
    setCompletion(null);
  }

  function replaceCurrentWithSources(
    index: number,
    sources: string[],
    focus?: { blockOffset?: number; line?: number; offset?: number },
  ) {
    const meta = parsedBlocks[index];
    if (!meta) return;
    const nonEmpty = sources.filter((source) => source.trim().length > 0);
    finishSimpleSession();
    closeSlash();
    setCompletion(null);
    if (nonEmpty.length === 0) {
      const next = removeBlockSource(bodyRef.current, meta);
      applyDiscreteBody(next);
      setEditingBlock(null);
      setNewBlockAt(index - 1);
      setNewBlock("");
      setFocusRequest({ target: "new", start: 0, end: 0 });
      return;
    }
    const replacement = nonEmpty.join("\n\n");
    const next = replaceBlockRange(bodyRef.current, meta, replacement);
    applyDiscreteBody(next);
    sessionBeforeRef.current = null;
    const leadingEmpty = Math.max(0, sources.findIndex((source) => source.trim().length > 0));
    const blockOffset = focus?.blockOffset ?? leadingEmpty;
    if (blockOffset >= nonEmpty.length) {
      setEditingBlock(null);
      setNewBlockAt(index + nonEmpty.length - 1);
      setNewBlock("");
      setFocusRequest({ target: "new", start: 0, end: 0 });
      return;
    }
    const targetIndex = index + Math.max(0, blockOffset - leadingEmpty);
    const targetSource = nonEmpty[Math.min(targetIndex - index, nonEmpty.length - 1)];
    const targetMeta = parseBlocks(targetSource)[0];
    if (targetMeta?.kind === "table") {
      setEditingBlock(null);
      setNewBlockAt(null);
      focusTableCell(targetIndex);
      return;
    }
    if (targetMeta && isStructuralKind(targetMeta.kind)) {
      setEditingBlock(null);
      setSourceEditingBlock(targetIndex);
      sourceEditingBlockRef.current = targetIndex;
      setSourceDraft(targetSource);
      sourceDraftRef.current = targetSource;
      setSourceSelection(null);
      sourceSessionBeforeRef.current = next;
      setSourceSessionKey((value) => value + 1);
      return;
    }
    if (targetMeta && !simpleKindOf(targetMeta.kind)) {
      setEditingBlock(null);
      setNewBlockAt(targetIndex);
      setNewBlock("");
      setFocusRequest({ target: "new", start: 0, end: 0 });
      return;
    }
    setNewBlockAt(null);
    setEditingBlock(targetIndex);
    setSimpleSessionKey((value) => value + 1);
    setSimpleInitialFocus({ line: focus?.line, offset: focus?.offset ?? 0 });
  }

  function mergeCurrentWithPrev(index: number, text: string) {
    if (index <= 0) return;
    const prevMeta = parsedBlocks[index - 1];
    const curMeta = parsedBlocks[index];
    if (!prevMeta || !curMeta) return;
    const prevKind = simpleKindOf(prevMeta.kind);
    if (!prevKind) return;
    let merged: string;
    if (prevKind === "list" || prevKind === "todo") {
      const prefix = prevKind === "todo" ? "- [ ] " : "- ";
      const appended = text
        .split("\n")
        .map((line) => `${prefix}${line}`)
        .join("\n");
      merged = `${prevMeta.source}\n${appended}`;
    } else if (prevKind === "quote") {
      merged = `${prevMeta.source}${text ? `\n> ${text.replace(/\n/g, "\n> ")}` : ""}`;
    } else {
      merged = `${prevMeta.source}${text}`;
    }
    const withoutCurrent = removeBlockSource(bodyRef.current, curMeta);
    const next = replaceBlockRange(withoutCurrent, prevMeta, merged);
    applyDiscreteBody(next);
    sessionBeforeRef.current = null;
    setEditingBlock(index - 1);
    setSimpleSessionKey((value) => value + 1);
    setSimpleInitialFocus({ offset: merged.length });
  }

  function nearestSimpleBlock(index: number, direction: -1 | 1): number {
    for (let i = index + direction; i >= 0 && i < parsedBlocks.length; i += direction) {
      if (simpleKindOf(parsedBlocks[i].kind)) return i;
    }
    return -1;
  }

  function deleteCurrentSimpleBlock(index: number) {
    const meta = parsedBlocks[index];
    if (!meta) return;
    const prevIndex = nearestSimpleBlock(index, -1);
    const nextIndex = nearestSimpleBlock(index, 1);
    const next = removeBlockSource(bodyRef.current, meta);
    applyDiscreteBody(next);
    sessionBeforeRef.current = null;
    sourceSessionBeforeRef.current = null;
    setSourceEditingBlock(null);
    setSourceDraft("");
    setSourceSelection(null);
    setSourceInsertRequest(null);
    setEditingBlock(null);
    if (prevIndex >= 0) {
      setEditingBlock(prevIndex);
      setSimpleSessionKey((value) => value + 1);
      setSimpleInitialFocus(simpleEndFocus(parsedBlocks[prevIndex]));
      return;
    }
    if (nextIndex >= 0) {
      const shifted = nextIndex - 1;
      setEditingBlock(shifted);
      setSimpleSessionKey((value) => value + 1);
      setSimpleInitialFocus({ offset: 0 });
      return;
    }
    setNewBlockAt(index - 1);
    setNewBlock("");
    setFocusRequest({ target: "new", start: 0, end: 0 });
  }

  function applySourceDraft(index: number, raw: string) {
    const meta = parseBlocks(bodyRef.current)[index];
    if (!meta) return;
    const draft = normalizeSourceDraft(raw);
    const before = sourceSessionBeforeRef.current ?? bodyRef.current;
    const next =
      draft.trim() === ""
        ? removeBlockSource(bodyRef.current, meta)
        : replaceBlockRange(bodyRef.current, meta, draft);
    if (next !== bodyRef.current) {
      if (before !== next) pushUndo(before);
      bodyRef.current = next;
      setBody(next);
    }
  }

  function commitPendingSourceDraft() {
    const index = sourceEditingBlockRef.current;
    if (index === null) return;
    applySourceDraft(index, sourceDraftRef.current);
    sourceSessionBeforeRef.current = null;
    sourceEditingBlockRef.current = null;
    sourceDraftRef.current = "";
    setSourceEditingBlock(null);
    setSourceDraft("");
    setSourceSelection(null);
    setSourceInsertRequest(null);
    closeSlash();
    setCompletion(null);
  }

  function commitSourceEdit(value?: string) {
    const index = sourceEditingBlockRef.current ?? sourceEditingBlock;
    if (index === null) return;
    applySourceDraft(index, value ?? sourceDraftRef.current ?? sourceDraft);
    sourceSessionBeforeRef.current = null;
    sourceEditingBlockRef.current = null;
    sourceDraftRef.current = "";
    setSourceEditingBlock(null);
    setSourceDraft("");
    setSourceSelection(null);
    setSourceInsertRequest(null);
    closeSlash();
    setCompletion(null);
  }

  function handleBlockPointerDown(event: React.PointerEvent, index: number) {
    if (!isNarrow || editingBlock !== null || sourceEditingBlock !== null) return;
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
        startX: start.startX,
        startY: start.startY,
        lastX: start.startX,
        lastY: start.startY,
        moved: false,
      };
      setTouchDrag({ fromIndex: index, x: start.startX, y: start.startY });
      if (navigator.vibrate) navigator.vibrate(10);
    }, 450);
  }

  function applyDrop(from: number, indicator: DropIndicator): number {
    let target = indicator.position === "before" ? indicator.index : indicator.index + 1;
    if (from < target) target -= 1;
    if (target === from) return from;
    applyDiscreteBody(moveBlockPreserving(bodyRef.current, parseBlocks(bodyRef.current), from, target));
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
        if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 10) {
          drag.moved = true;
        }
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
      if (!drag.moved) {
        // Long-press without moving: same block menu as desktop right-click.
        setSelectedBlock(drag.fromIndex);
        const row = editorScrollRef.current?.querySelector<HTMLElement>(
          `[data-block-row="${drag.fromIndex}"]`,
        );
        row?.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX: drag.startX,
            clientY: drag.startY,
            button: 2,
          }),
        );
        return;
      }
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
    if (selectedBlock === null) return;
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (!target?.closest) return;
      if (
        target.closest(
          ".block-row, .block-actionbar, .block-convert-popover, .slash-pop, .dropdown, .modal-overlay, .completion-menu, .sel-toolbar, .touch-block-ghost, .editor-mobile-toolbar, [data-slot^='context-menu']",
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
  }, [selectedBlock]);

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
      copy: event.altKey,
    };
    setDraggingBlock(index);
    setBlockMenu(null);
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
        openSlash("new", value.slice(1), -1, newBlockRef.current);
      }
    } else if (slashMenu?.anchor === "new") {
      closeSlash();
    }
  }

  function handleSlashKey(event: React.KeyboardEvent, target: "new" | "block"): boolean {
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

  function insertBlockAt(insertPos: number, content: string) {
    const currentBlocks = parseBlocks(bodyRef.current);
    applyDiscreteBody(insertBlocksPreserving(bodyRef.current, currentBlocks, insertPos, [content]));
    return insertPos;
  }

  function insertStructuralBlock(insertPos: number, content: string, selection?: { start: number; end: number }) {
    const currentBlocks = parseBlocks(bodyRef.current);
    applyDiscreteBody(insertBlocksPreserving(bodyRef.current, currentBlocks, insertPos, [content]));
    setEditingBlock(null);
    setSourceEditingBlock(insertPos);
    sourceEditingBlockRef.current = insertPos;
    setSourceDraft(content);
    sourceDraftRef.current = content;
    setSourceSelection(selection ?? null);
    setSourceInsertRequest(null);
    sourceSessionBeforeRef.current = bodyRef.current;
    setSourceSessionKey((value) => value + 1);
    closeSlash();
    setCompletion(null);
    setNewBlockAt(null);
    setNewBlock("");
  }

  function replaceBlockWithSource(index: number, content: string, selection?: { start: number; end: number }) {
    const meta = parsedBlocks[index];
    if (!meta) return;
    const next = replaceBlockRange(bodyRef.current, meta, content);
    applyDiscreteBody(next);
    setEditingBlock(null);
    setSourceEditingBlock(index);
    sourceEditingBlockRef.current = index;
    setSourceDraft(content);
    sourceDraftRef.current = content;
    setSourceSelection(selection ?? null);
    setSourceInsertRequest(null);
    sourceSessionBeforeRef.current = next;
    setSourceSessionKey((value) => value + 1);
    closeSlash();
    setCompletion(null);
    setNewBlockAt(null);
    setNewBlock("");
  }

  function openSimpleSkeletonCompletion(skeleton: { openCompletion?: "wiki" | "embed"; selection?: { start: number; end: number } }) {
    if (!skeleton.openCompletion) return;
    const end = skeleton.selection?.end ?? 2;
    setCompletion({
      start: 0,
      end,
      query: "",
      embed: skeleton.openCompletion === "embed",
      tagMode: false,
      x: Math.max(12, window.innerWidth / 2 - 140),
      y: Math.max(120, window.innerHeight / 3),
      target: "simple",
    });
  }

  function insertSlash(item: SlashItemDef) {
    const slash = slashMenu;
    if (!slash) return;
    const skeleton = slashSkeleton(item, lang);
    const structural = item.id === "code" || item.id === "mermaid" || item.id === "math" || item.id === "callout";
    closeSlash();
    finishSimpleSession();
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
      if (item.id === "table") {
        insertTableBlock(insertPos, skeleton.content);
        return;
      }
      if (structural) {
        insertStructuralBlock(insertPos, skeleton.content, skeleton.selection);
        return;
      }
      const currentBlocks = parseBlocks(bodyRef.current);
      applyDiscreteBody(insertBlocksPreserving(bodyRef.current, currentBlocks, insertPos, [skeleton.content]));
      setNewBlock("");
      setNewBlockAt(null);
      setEditingBlock(insertPos);
      setSimpleSessionKey((value) => value + 1);
      const selection = skeleton.selection ?? { start: skeleton.content.length, end: skeleton.content.length };
      setSimpleInitialFocus({ offset: selection.end });
      openSimpleSkeletonCompletion(skeleton);
      return;
    }
    const index = slash.blockIndex;
    if (index < 0 || index >= blocks.length) return;
    if (skeleton.newBlockAfter) {
      const meta = parsedBlocks[index];
      applyDiscreteBody(
        meta ? replaceBlockRange(bodyRef.current, meta, skeleton.content) : bodyRef.current,
      );
      setEditingBlock(null);
      setNewBlockAt(index);
      setNewBlock("");
      setFocusRequest({ target: "new", start: 0, end: 0 });
      return;
    }
    if (skeleton.emptyParagraph) {
      const meta = parsedBlocks[index];
      applyDiscreteBody(meta ? removeBlockLines(bodyRef.current, meta) : bodyRef.current);
      setEditingBlock(null);
      setNewBlockAt(index - 1);
      setNewBlock("");
      setFocusRequest({ target: "new", start: 0, end: 0 });
      return;
    }
    if (item.id === "table") {
      const meta = parsedBlocks[index];
      applyDiscreteBody(
        meta ? replaceBlockRange(bodyRef.current, meta, skeleton.content) : bodyRef.current,
      );
      sessionBeforeRef.current = null;
      setEditingBlock(null);
      setNewBlockAt(null);
      focusTableCell(index);
      return;
    }
    if (structural) {
      replaceBlockWithSource(index, skeleton.content, skeleton.selection);
      return;
    }
    const meta = parsedBlocks[index];
    const next = meta
      ? replaceBlockRange(bodyRef.current, meta, skeleton.content)
      : insertBlocksPreserving(bodyRef.current, parseBlocks(bodyRef.current), index + 1, [skeleton.content]);
    applyDiscreteBody(next);
    sessionBeforeRef.current = null;
    setEditingBlock(index);
    setSimpleSessionKey((value) => value + 1);
    const selection = skeleton.selection ?? { start: skeleton.content.length, end: skeleton.content.length };
    setSimpleInitialFocus({ offset: selection.end });
    openSimpleSkeletonCompletion(skeleton);
  }

  function moveBlock(index: number, delta: number) {
    commitPendingSourceDraft();
    const parsed = parseBlocks(bodyRef.current);
    const target = index + delta;
    if (target < 0 || target >= parsed.length) return;
    finishSimpleSession();
    applyDiscreteBody(moveBlockPreserving(bodyRef.current, parsed, index, target));
    setBlockMenu(null);
    if (editingBlock === index) setEditingBlock(target);
    if (sourceEditingBlock === index) {
      setSourceEditingBlock(target);
      sourceEditingBlockRef.current = target;
    }
    onToast(delta < 0 ? tr(lang, "块已上移", "Block moved up") : tr(lang, "块已下移", "Block moved down"), "success");
  }

  function duplicateBlock(index: number) {
    commitPendingSourceDraft();
    const parsed = parseBlocks(bodyRef.current);
    if (!parsed[index]) return;
    applyDiscreteBody(
      insertBlocksPreserving(bodyRef.current, parsed, index + 1, [parsed[index].source]),
    );
    setBlockMenu(null);
    onToast(tr(lang, "块已复制", "Block duplicated"), "success");
  }

  function deleteBlock(index: number) {
    commitPendingSourceDraft();
    finishSimpleSession();
    const meta = parseBlocks(bodyRef.current)[index];
    if (!meta) return;
    applyDiscreteBody(removeBlockLines(bodyRef.current, meta));
    if (editingBlock === index) setEditingBlock(null);
    if (sourceEditingBlock === index) {
      setSourceEditingBlock(null);
      sourceEditingBlockRef.current = null;
    }
    setBlockMenu(null);
    onToast(tr(lang, "块已删除", "Block deleted"), "success");
  }

  function replaceBlock(index: number, updated: string) {
    const meta = parsedBlocks[index];
    if (!meta) return;
    const next = replaceBlockRange(bodyRef.current, meta, updated);
    applyDiscreteBody(next);
  }

  function replaceBlockSpan(index: number, count: number, updated: string) {
    const meta = parsedBlocks[index];
    const endMeta = parsedBlocks[index + Math.max(1, count) - 1];
    if (!meta || !endMeta) return;
    const next = replaceBlockRange(
      bodyRef.current,
      { ...meta, endLine: endMeta.endLine },
      updated,
    );
    applyDiscreteBody(next);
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


  /* ---- Block menu (right-click / long-press / grip, design §4) ---- */

  function writeClipboard(text: string, doneMessage: string) {
    const pending = navigator.clipboard?.writeText(text);
    if (!pending) {
      onToast(tr(lang, "无法访问剪贴板，请用快捷键复制", "Clipboard unavailable; use the keyboard shortcut"), "error");
      return;
    }
    void pending.then(
      () => onToast(doneMessage, "success"),
      () => onToast(tr(lang, "无法访问剪贴板，请用快捷键复制", "Clipboard unavailable; use the keyboard shortcut"), "error"),
    );
  }

  /** Snapshot the selection the menu should act on, before it opens. */
  function captureMenuContext(index: number) {
    let context: BlockMenuContext = { index, text: null };
    const sourceTextarea = activeSourceRef.current;
    if (
      sourceEditingBlock === index &&
      sourceTextarea &&
      sourceTextarea.selectionStart !== sourceTextarea.selectionEnd
    ) {
      const start = sourceTextarea.selectionStart;
      const end = sourceTextarea.selectionEnd;
      context = {
        index,
        text: sourceTextarea.value.slice(start, end),
        source: { start, end },
      };
    } else {
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed && selection.rangeCount > 0) {
        const range = selection.getRangeAt(0);
        const row = editorScrollRef.current?.querySelector<HTMLElement>(
          `[data-block-row="${index}"]`,
        );
        if (row?.contains(range.startContainer) && row.contains(range.endContainer)) {
          context = { index, text: selection.toString() };
          const startEl =
            range.startContainer.nodeType === 1
              ? (range.startContainer as Element)
              : range.startContainer.parentElement;
          const editable = startEl?.closest<HTMLElement>(".simple-editable");
          if (editable && editingBlock === index && editable.contains(range.endContainer)) {
            const pre = document.createRange();
            pre.selectNodeContents(editable);
            pre.setEnd(range.startContainer, range.startOffset);
            const start = pre.toString().length;
            context.simple = {
              line:
                editable.dataset.line === undefined
                  ? undefined
                  : Number(editable.dataset.line),
              start,
              end: start + context.text!.length,
            };
          }
        }
      }
    }
    menuContextRef.current = context;
  }

  function menuContextFor(index: number): BlockMenuContext {
    const context = menuContextRef.current;
    return context && context.index === index ? context : { index, text: null };
  }

  function replaceMenuSelection(context: BlockMenuContext, replacement: string): boolean {
    if (context.simple) {
      simpleInsertSeqRef.current += 1;
      setSimpleInsertRequest({
        text: replacement,
        start: context.simple.start,
        end: context.simple.end,
        line: context.simple.line,
        seq: simpleInsertSeqRef.current,
        selectStart: context.simple.start + replacement.length,
      });
      return true;
    }
    if (context.source) {
      const value = sourceDraftRef.current;
      const next =
        value.slice(0, context.source.start) + replacement + value.slice(context.source.end);
      sourceDraftRef.current = next;
      setSourceDraft(next);
      return true;
    }
    return false;
  }

  function copyFromMenu(index: number) {
    const context = menuContextFor(index);
    const text = context.text ?? parseBlocks(bodyRef.current)[index]?.source ?? "";
    writeClipboard(
      text,
      context.text
        ? tr(lang, "已复制选中文本", "Selection copied")
        : tr(lang, "块 Markdown 已复制", "Block Markdown copied"),
    );
  }

  function cutFromMenu(index: number) {
    const context = menuContextFor(index);
    copyFromMenu(index);
    if (context.text !== null && replaceMenuSelection(context, "")) return;
    deleteBlock(index);
  }

  async function pasteFromMenu(index: number) {
    const context = menuContextFor(index);
    let text = "";
    try {
      text = (await navigator.clipboard?.readText()) ?? "";
    } catch {
      text = "";
    }
    if (!text) {
      onToast(
        tr(lang, "无法读取剪贴板，请用 Ctrl/Cmd+V 粘贴", "Cannot read clipboard; paste with Ctrl/Cmd+V"),
        "error",
      );
      return;
    }
    if (context.text !== null && replaceMenuSelection(context, text)) return;
    const sources = parsePastedText(text);
    if (sources.length === 0) return;
    commitPendingSourceDraft();
    finishSimpleSession();
    const parsed = parseBlocks(bodyRef.current);
    applyDiscreteBody(insertBlocksPreserving(bodyRef.current, parsed, index + 1, sources));
    onToast(tr(lang, "已粘贴为块", "Pasted as blocks"), "success");
  }

  function blockMenuEntries(index: number): BlockMenuEntry[] {
    const meta = parsedBlocks[index];
    const context = menuContextFor(index);
    const hasSelection = context.text !== null;
    const convertible =
      meta && !(isStructuralKind(meta.kind) && meta.kind !== "callout") && meta.kind !== "divider";
    const entries: BlockMenuEntry[] = [
      {
        type: "item",
        id: "cut",
        label: hasSelection ? tr(lang, "剪切选中文本", "Cut selection") : tr(lang, "剪切块", "Cut block"),
        icon: <Scissors className="size-3.5" />,
        shortcut: "⌘X",
        onSelect: () => cutFromMenu(index),
      },
      {
        type: "item",
        id: "copy",
        label: hasSelection
          ? tr(lang, "复制选中文本", "Copy selection")
          : tr(lang, "复制块 Markdown", "Copy block Markdown"),
        icon: <Copy className="size-3.5" />,
        shortcut: "⌘C",
        onSelect: () => copyFromMenu(index),
      },
      {
        type: "item",
        id: "paste",
        label: hasSelection ? tr(lang, "粘贴替换选中", "Paste over selection") : tr(lang, "粘贴为块", "Paste as blocks"),
        icon: <ClipboardPaste className="size-3.5" />,
        shortcut: "⌘V",
        onSelect: () => void pasteFromMenu(index),
      },
      { type: "separator", id: "sep-convert" },
      {
        type: "submenu",
        id: "turn-into",
        label: tr(lang, "转换为", "Turn into"),
        icon: <Type className="size-3.5" />,
        disabled: !convertible,
        entries: BLOCK_CONVERT_TYPES.map((type) => ({
          type: "item" as const,
          id: `turn-${type.id}`,
          label: tr(lang, type.zh, type.en),
          disabled: blockTypeOf(blocks[index] ?? "") === type.id,
          onSelect: () => convertBlock(index, type.id),
        })),
      },
      sourceEditingBlock === index
        ? {
            type: "item",
            id: "source-done",
            label: tr(lang, "完成源码编辑", "Finish source edit"),
            icon: <FileCode2 className="size-3.5" />,
            onSelect: () => commitSourceEdit(),
          }
        : {
            type: "item",
            id: "source",
            label: tr(lang, "源码编辑", "Edit source"),
            icon: <FileCode2 className="size-3.5" />,
            onSelect: () => enterSourceEdit(index),
          },
      { type: "separator", id: "sep-move" },
      {
        type: "item",
        id: "move-up",
        label: tr(lang, "上移一块", "Move up"),
        icon: <ArrowUp className="size-3.5" />,
        shortcut: "⌘⇧↑",
        disabled: index === 0,
        onSelect: () => moveBlock(index, -1),
      },
      {
        type: "item",
        id: "move-down",
        label: tr(lang, "下移一块", "Move down"),
        icon: <ArrowDown className="size-3.5" />,
        shortcut: "⌘⇧↓",
        disabled: index >= blocks.length - 1,
        onSelect: () => moveBlock(index, 1),
      },
      {
        type: "item",
        id: "duplicate",
        label: tr(lang, "复制一份", "Duplicate"),
        icon: <Copy className="size-3.5" />,
        shortcut: "⌘D",
        onSelect: () => duplicateBlock(index),
      },
      {
        type: "item",
        id: "copy-text",
        label: tr(lang, "复制块纯文本", "Copy block text"),
        icon: <Link className="size-3.5" />,
        onSelect: () => copyBlockText(index),
      },
      { type: "separator", id: "sep-delete" },
      {
        type: "item",
        id: "delete",
        label: tr(lang, "删除块", "Delete block"),
        icon: <Trash2 className="size-3.5" />,
        danger: true,
        onSelect: () => {
          deleteBlock(index);
          clearBlockSelection();
        },
      },
    ];
    return entries;
  }

  /* Block-selection keyboard mode (§3): Esc selects a block (handled where
   * editing ends), arrows move, Shift+arrows extend, Enter edits,
   * Delete deletes, Cmd/Ctrl+D duplicates, Cmd/Ctrl+Shift+arrows move,
   * Cmd/Ctrl+A widens to all blocks, Cmd/Ctrl+C/X copy/cut Markdown. */
  useEffect(() => {
    if (selectedBlock === null || editingBlock !== null || sourceEditingBlock !== null || sourceMode) {
      return;
    }
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target?.closest?.(
          "input, textarea, [contenteditable='true'], .modal-overlay, .cmd-overlay, [data-slot='context-menu-content']",
        )
      ) {
        return;
      }
      const range = selectedRange ?? { anchor: selectedBlock, focus: selectedBlock };
      const lo = Math.min(range.anchor, range.focus);
      const hi = Math.max(range.anchor, range.focus);
      const mod = event.metaKey || event.ctrlKey;
      if (event.key === "Escape") {
        event.preventDefault();
        clearBlockSelection();
      } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        const delta = event.key === "ArrowUp" ? -1 : 1;
        event.preventDefault();
        if (mod && event.shiftKey) {
          moveBlock(selectedBlock, delta);
          const targetIndex = Math.max(0, Math.min(blocks.length - 1, selectedBlock + delta));
          selectBlock(targetIndex);
        } else {
          const next = Math.max(0, Math.min(blocks.length - 1, selectedBlock + delta));
          selectBlock(next, event.shiftKey);
        }
      } else if (event.key === "Enter") {
        event.preventDefault();
        clearBlockSelection();
        enterBlockEdit(selectedBlock);
      } else if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        let nextBody = bodyRef.current;
        for (let i = hi; i >= lo; i -= 1) {
          const meta = parseBlocks(nextBody)[i];
          if (meta) nextBody = removeBlockLines(nextBody, meta);
        }
        applyDiscreteBody(nextBody);
        clearBlockSelection();
        onToast(tr(lang, "块已删除", "Block deleted"), "success");
      } else if (mod && event.key.toLowerCase() === "d") {
        event.preventDefault();
        const parsed = parseBlocks(bodyRef.current);
        const sources = parsed.slice(lo, hi + 1).map((block) => block.source);
        applyDiscreteBody(insertBlocksPreserving(bodyRef.current, parsed, hi + 1, sources));
        selectBlock(hi + sources.length);
        onToast(tr(lang, "块已复制", "Block duplicated"), "success");
      } else if (mod && event.key.toLowerCase() === "a") {
        event.preventDefault();
        setSelectedRange({ anchor: 0, focus: blocks.length - 1 });
        setSelectedBlock(blocks.length - 1);
      } else if (mod && (event.key.toLowerCase() === "c" || event.key.toLowerCase() === "x")) {
        event.preventDefault();
        const parsed = parseBlocks(bodyRef.current);
        const text = parsed.slice(lo, hi + 1).map((block) => block.source).join("\n\n");
        writeClipboard(text, tr(lang, "块 Markdown 已复制", "Block Markdown copied"));
        if (event.key.toLowerCase() === "x") {
          let nextBody = bodyRef.current;
          for (let i = hi; i >= lo; i -= 1) {
            const meta = parseBlocks(nextBody)[i];
            if (meta) nextBody = removeBlockLines(nextBody, meta);
          }
          applyDiscreteBody(nextBody);
          clearBlockSelection();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedBlock, selectedRange, editingBlock, sourceEditingBlock, sourceMode, blocks.length, lang]);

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
    commitPendingSourceDraft();
    const meta = parseBlocks(bodyRef.current)[index];
    if (!meta) return;
    // Structural blocks (table/code/mermaid/math/divider) have no lossless
    // plain-text content to re-wrap; converting them would guess semantics.
    if (isStructuralKind(meta.kind) && meta.kind !== "callout") return;
    if (meta.kind === "divider") return;
    finishSimpleSession();
    const content = stripBlockMarkers(meta.source);
    const lines = content.split("\n");
    let updated = content;
    if (type === "h1") updated = `# ${content}`;
    else if (type === "h2") updated = `## ${content}`;
    else if (type === "h3") updated = `### ${content}`;
    else if (type === "ul") updated = lines.map((line) => `- ${line}`).join("\n");
    else if (type === "ol") updated = lines.map((line, i) => `${i + 1}. ${line}`).join("\n");
    else if (type === "todo") updated = lines.map((line) => `- [ ] ${line}`).join("\n");
    else if (type === "quote") updated = lines.map((line) => `> ${line}`).join("\n");
    else if (type === "code") updated = "```\n" + content + "\n```";
    else if (type === "callout") {
      updated = [lines[0] ? `> [!note] ${lines[0]}` : "> [!note] ", ...lines.slice(1).map((line) => `> ${line}`)].join("\n");
    } else updated = content;
    const next = replaceBlockRange(bodyRef.current, meta, updated);
    applyDiscreteBody(next);
    sessionBeforeRef.current = null;
    setBlockMenu(null);
    if (type === "callout" || type === "code") {
      setEditingBlock(null);
      setSelectedBlock(null);
      setSourceEditingBlock(index);
      sourceEditingBlockRef.current = index;
      setSourceDraft(updated);
      sourceDraftRef.current = updated;
      setSourceSelection(null);
      sourceSessionBeforeRef.current = next;
      setSourceSessionKey((value) => value + 1);
    } else if (editingBlock === index) {
      setEditingBlock(index);
      setSimpleSessionKey((value) => value + 1);
      setSimpleInitialFocus({ offset: updated.length });
    } else if (selectedBlock === index) {
      setSelectedBlock(null);
    }
    onToast(tr(lang, "块类型已转换", "Block type changed"), "success");
  }

  function openNewBlockBefore(index: number) {
    commitPendingSourceDraft();
    setBlockMenu(null);
    finishSimpleSession();
    setEditingBlock(null);
    setSourceEditingBlock(null);
    setNewBlockAt(index - 1);
    setNewBlock("");
    openSlash("new", "");
    setFocusRequest({ target: "new", start: 0, end: 0 });
  }

  function openNewBlockAfter(index: number) {
    commitPendingSourceDraft();
    setBlockMenu(null);
    finishSimpleSession();
    setEditingBlock(null);
    setSourceEditingBlock(null);
    setNewBlockAt(index);
    setNewBlock("");
    openSlash("new", "");
    setFocusRequest({ target: "new", start: 0, end: 0 });
  }

  function openNewBlockAtEnd() {
    commitPendingSourceDraft();
    setBlockMenu(null);
    finishSimpleSession();
    setEditingBlock(null);
    setSourceEditingBlock(null);
    const currentBlocks = parseBlocks(bodyRef.current);
    setNewBlockAt(currentBlocks.length - 1);
    setNewBlock("");
    openSlash("new", "");
    setFocusRequest({ target: "new", start: 0, end: 0 });
  }

  function addBlock(keepEndFocus = false) {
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
    closeSlash();
    if (keepEndFocus) {
      setNewBlockAt(insertPos);
      setFocusRequest({ target: "new", start: 0, end: 0 });
    } else {
      setNewBlockAt(null);
    }
  }

  function insertToolbarItem(id: string) {
    const item = SLASH_ITEMS.find((entry) => entry.id === id);
    if (!item) return;
    commitPendingSourceDraft();
    const skeleton = slashSkeleton(item, lang);
    closeSlash();
    clearBlockSelection();
    finishSimpleSession();
    const insertPos = parseBlocks(bodyRef.current).length;
    const structural = item.id === "code" || item.id === "mermaid" || item.id === "math" || item.id === "callout";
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
    if (item.id === "table") {
      insertTableBlock(insertPos, skeleton.content);
      return;
    }
    if (structural) {
      insertStructuralBlock(insertPos, skeleton.content, skeleton.selection);
      return;
    }
    insertBlockAt(insertPos, skeleton.content);
    setEditingBlock(insertPos);
    setSimpleSessionKey((value) => value + 1);
    const selection = skeleton.selection ?? { start: skeleton.content.length, end: skeleton.content.length };
    setSimpleInitialFocus({ offset: selection.end });
    openSimpleSkeletonCompletion(skeleton);
  }

  function selPosition(rect: { left: number; width: number; top: number; bottom: number }) {
    const margin = Math.min(190, Math.max(60, window.innerWidth / 2 - 8));
    const x = Math.max(margin, Math.min(rect.left + rect.width / 2, window.innerWidth - margin));
    const below = rect.top < 76;
    return { x, y: below ? rect.bottom : rect.top, below };
  }

  function trackTextareaSelection(target: "new", event?: React.MouseEvent | React.KeyboardEvent) {
    if (selLinkModeRef.current) return;
    const textarea = newBlockRef.current;
    if (!textarea) return;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    if (start === end || !textarea.value.slice(start, end).trim()) {
      if (selMenuRef.current?.target === target) setSelectionMenu(null);
      return;
    }
    const rect = textarea.getBoundingClientRect();
    const cx = event && "clientX" in event ? event.clientX : rect.left + 80;
    const cy = event && "clientY" in event ? event.clientY : rect.top + 24;
    const text = textarea.value.slice(start, end);
    const before = textarea.value.slice(0, start);
    const after = textarea.value.slice(end);
    const linkMatch = after.match(/^\]\(([^)]*)\)/);
    setSelectionMenu({
      ...selPosition({ left: cx, width: 0, top: cy, bottom: cy }),
      target,
      start,
      end,
      text,
      active: detectSelActive(before, text, after),
      linkUrl: linkMatch?.[1] ?? "",
      linkAfterLen: linkMatch?.[0].length ?? 0,
    });
  }

  function simpleSelectionMenu(): SelectionMenu | null {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
    const range = selection.getRangeAt(0);
    const startEl =
      range.startContainer.nodeType === 1
        ? (range.startContainer as Element)
        : range.startContainer.parentElement;
    const editable = startEl?.closest<HTMLElement>(".simple-editable");
    if (!editable || !editable.contains(range.endContainer)) return null;
    // §5.1 scope: only regions marked inline-formatable pop the menu.
    if (editable.closest("[data-selection-scope]")?.getAttribute("data-selection-scope") !== "inline") {
      return null;
    }
    const text = range.toString();
    if (!text.trim()) return null;
    const pre = document.createRange();
    pre.selectNodeContents(editable);
    pre.setEnd(range.startContainer, range.startOffset);
    const post = document.createRange();
    post.selectNodeContents(editable);
    post.setStart(range.endContainer, range.endOffset);
    const before = pre.toString();
    const after = post.toString();
    const start = before.length;
    const end = start + text.length;
    const linkMatch = after.match(/^\]\(([^)]*)\)/);
    selEditableRef.current = editable;
    return {
      ...selPosition(range.getBoundingClientRect()),
      target: "simple",
      start,
      end,
      line: editable.dataset.line === undefined ? undefined : Number(editable.dataset.line),
      text,
      active: detectSelActive(before, text, after),
      linkUrl: linkMatch?.[1] ?? "",
      linkAfterLen: linkMatch?.[0].length ?? 0,
    };
  }

  useEffect(() => {
    if (!selectionMenu) setSelLinkMode(false);
  }, [selectionMenu]);

  useEffect(() => {
    let pointerDown = false;
    let timer: number | null = null;
    const schedule = (delay: number) => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        if (selLinkModeRef.current) return;
        const menu = simpleSelectionMenu();
        if (menu) setSelectionMenu(menu);
        else if (selMenuRef.current?.target === "simple") setSelectionMenu(null);
      }, delay);
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target?.closest?.(".sel-toolbar")) return;
      if (target?.closest?.(".simple-editable")) {
        pointerDown = true;
        if (timer !== null) window.clearTimeout(timer);
        if (selMenuRef.current?.target === "simple") setSelectionMenu(null);
      } else if (!target?.closest?.("textarea")) {
        setSelectionMenu(null);
      }
    };
    const onPointerUp = () => {
      if (!pointerDown) return;
      pointerDown = false;
      schedule(30);
    };
    const onSelectionChange = () => {
      if (selLinkModeRef.current || pointerDown) return;
      schedule(selMenuRef.current?.target === "simple" ? 0 : 160);
    };
    const onScroll = () => {
      if (selLinkModeRef.current || selMenuRef.current?.target !== "simple") return;
      const menu = simpleSelectionMenu();
      if (menu) setSelectionMenu(menu);
    };
    const onResize = () => setSelectionMenu(null);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("pointerup", onPointerUp);
    document.addEventListener("pointercancel", onPointerUp);
    document.addEventListener("selectionchange", onSelectionChange);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("pointerup", onPointerUp);
      document.removeEventListener("pointercancel", onPointerUp);
      document.removeEventListener("selectionchange", onSelectionChange);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function applySelReplacement(
    menu: SelectionMenu,
    rangeStart: number,
    rangeEnd: number,
    replacement: string,
    selectStart: number,
    selectEnd: number,
  ) {
    if (menu.target === "simple") {
      simpleInsertSeqRef.current += 1;
      setSimpleInsertRequest({
        text: replacement,
        start: rangeStart,
        end: rangeEnd,
        line: menu.line,
        seq: simpleInsertSeqRef.current,
        selectStart,
        selectEnd,
      });
      return;
    }
    const textarea = newBlockRef.current;
    if (!textarea) return;
    const value = textarea.value;
    const next = `${value.slice(0, rangeStart)}${replacement}${value.slice(rangeEnd)}`;
    setNewBlock(next);
    const before = next.slice(0, selectStart);
    const selected = next.slice(selectStart, selectEnd);
    const after = next.slice(selectEnd);
    const linkMatch = after.match(/^\]\(([^)]*)\)/);
    setSelectionMenu({
      ...menu,
      start: selectStart,
      end: selectEnd,
      text: selected,
      active: detectSelActive(before, selected, after),
      linkUrl: linkMatch?.[1] ?? "",
      linkAfterLen: linkMatch?.[0].length ?? 0,
    });
    requestAnimationFrame(() => {
      textarea.focus();
      textarea.setSelectionRange(selectStart, selectEnd);
    });
  }

  function toggleSelFormat(format: SelFormat, open: string, close: string) {
    const menu = selectionMenu;
    if (!menu) return;
    if (format === "link") {
      setSelLinkUrl(menu.linkUrl);
      setSelLinkMode(true);
      return;
    }
    const innerWrapped =
      menu.text.length > open.length + close.length &&
      menu.text.startsWith(open) &&
      menu.text.endsWith(close) &&
      !(format === "italic" && menu.text.startsWith("**"));
    if (menu.active[format] && innerWrapped) {
      const replacement = menu.text.slice(open.length, menu.text.length - close.length);
      applySelReplacement(menu, menu.start, menu.end, replacement, menu.start, menu.start + replacement.length);
    } else if (menu.active[format]) {
      applySelReplacement(
        menu,
        menu.start - open.length,
        menu.end + close.length,
        menu.text,
        menu.start - open.length,
        menu.end - open.length,
      );
    } else {
      applySelReplacement(
        menu,
        menu.start,
        menu.end,
        `${open}${menu.text}${close}`,
        menu.start + open.length,
        menu.end + open.length,
      );
    }
  }

  function clearSelFormat() {
    const menu = selectionMenu;
    if (!menu) return;
    const cleaned = clearInlineFormat(menu.text);
    applySelReplacement(menu, menu.start, menu.end, cleaned, menu.start, menu.start + cleaned.length);
  }

  function removeSelLink() {
    const menu = selectionMenu;
    if (!menu || !menu.active.link) return;
    applySelReplacement(
      menu,
      menu.start - 1,
      menu.end + menu.linkAfterLen,
      menu.text,
      menu.start - 1,
      menu.end - 1,
    );
  }

  function restoreSelFocus(menu: SelectionMenu) {
    if (menu.target === "simple") {
      const editable = selEditableRef.current;
      if (!editable) return;
      editable.focus();
      const selection = window.getSelection();
      if (!selection) return;
      const range = document.createRange();
      const walker = document.createTreeWalker(editable, NodeFilter.SHOW_TEXT);
      let remainingStart = menu.start;
      let remainingEnd = menu.end;
      let startNode: Node | null = null;
      let startAt = 0;
      let endNode: Node | null = null;
      let endAt = 0;
      let node = walker.nextNode();
      let last: Node | null = null;
      while (node) {
        const length = node.textContent?.length ?? 0;
        if (!startNode && remainingStart <= length) { startNode = node; startAt = remainingStart; }
        if (!endNode && remainingEnd <= length) { endNode = node; endAt = remainingEnd; break; }
        remainingStart -= length;
        remainingEnd -= length;
        last = node;
        node = walker.nextNode();
      }
      if (!startNode) { startNode = last; startAt = last?.textContent?.length ?? 0; }
      if (!endNode) { endNode = last; endAt = last?.textContent?.length ?? 0; }
      if (startNode && endNode) {
        range.setStart(startNode, startAt);
        range.setEnd(endNode, endAt);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      return;
    }
    const textarea = newBlockRef.current;
    if (textarea) {
      textarea.focus();
      textarea.setSelectionRange(menu.start, menu.end);
    }
  }

  function applySelLink() {
    const menu = selectionMenu;
    if (!menu) return;
    const raw = selLinkUrl.trim();
    setSelLinkMode(false);
    if (!raw) {
      restoreSelFocus(menu);
      return;
    }
    const url = /^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith("#") || raw.startsWith("/") ? raw : `https://${raw}`;
    if (menu.active.link) {
      const replacement = `[${menu.text}](${url})`;
      applySelReplacement(menu, menu.start - 1, menu.end + menu.linkAfterLen, replacement, menu.start, menu.end);
    } else {
      const replacement = `[${menu.text}](${url})`;
      applySelReplacement(menu, menu.start, menu.end, replacement, menu.start + 1, menu.end + 1);
    }
  }

  function cancelSelLink() {
    const menu = selectionMenu;
    setSelLinkMode(false);
    if (menu) restoreSelFocus(menu);
  }

  function detectCompletion(target: "source" | "new", event: React.KeyboardEvent | React.MouseEvent) {
    if (!prefs.wikiComplete) {
      setCompletion(null);
      return;
    }
    const textarea = target === "source" ? sourceRef.current : newBlockRef.current;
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
    if (completion.target === "simple") {
      simpleInsertSeqRef.current += 1;
      setSimpleInsertRequest({
        text: value,
        start: completion.start,
        end: completion.end,
        line: completion.line,
        seq: simpleInsertSeqRef.current,
      });
      setCompletion(null);
      return;
    }
    const textarea = completion.target === "source" ? sourceRef.current : newBlockRef.current;
    if (!textarea) return;
    const current = textarea.value;
    const next = `${current.slice(0, completion.start)}${value}${current.slice(completion.end)}`;
    if (completion.target === "source") applyDiscreteBody(next);
    else setNewBlock(next);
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

  const coverPreset = coverPresetOf(cover);
  const coverSrc = cover.startsWith("http://") || cover.startsWith("https://")
    ? cover
    : `/api/asset/${encodePath(cover)}`;

  function insertBlocksAt(insertPos: number, sources: string[]) {
    const currentBlocks = parseBlocks(bodyRef.current);
    applyDiscreteBody(insertBlocksPreserving(bodyRef.current, currentBlocks, insertPos, sources));
    setNewBlock("");
    setNewBlockAt(null);
    closeSlash();
    setCompletion(null);
  }

  function handleNewBlockPaste(event: React.ClipboardEvent<HTMLTextAreaElement>) {
    const text = event.clipboardData.getData("text/plain");
    if (!text || !text.includes("\n")) return;
    event.preventDefault();
    const parts = parsePastedText(text);
    if (parts.length === 0) return;
    const insertPos = newBlockAt === null ? blocks.length : newBlockAt + 1;
    insertBlocksAt(insertPos, parts);
  }

  function handleNewBlockKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>, endRow = false) {
    if (event.nativeEvent.isComposing) return;
    if (handleSlashKey(event, "new")) return;
    if (
      event.key === "Backspace" &&
      event.currentTarget.selectionStart === 0 &&
      event.currentTarget.selectionEnd === 0
    ) {
      if (newBlock === "") {
        event.preventDefault();
        if (newBlockAt === null || newBlockAt >= parsedBlocks.length - 1) {
          const trimmed = bodyRef.current.replace(/\n[ \t]*\n$/, "\n");
          if (trimmed !== bodyRef.current) applyDiscreteBody(trimmed);
        }
        setNewBlockAt(null);
        setNewBlock("");
        closeSlash();
        const currentBlocks = parseBlocks(bodyRef.current);
        let prevIndex = -1;
        for (let i = currentBlocks.length - 1; i >= 0; i -= 1) {
          if (simpleKindOf(currentBlocks[i].kind)) {
            prevIndex = i;
            break;
          }
        }
        if (prevIndex >= 0) {
          setEditingBlock(prevIndex);
          setSimpleSessionKey((value) => value + 1);
          setSimpleInitialFocus(simpleEndFocus(currentBlocks[prevIndex]));
        }
        return;
      }
    }
    if (event.key === "Escape") {
      setNewBlockAt(null);
      setNewBlock("");
      closeSlash();
      return;
    }
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      addBlock(endRow);
      return;
    }
    if (
      endRow &&
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.altKey &&
      newBlock.trim() !== "---" &&
      newBlock.trim() !== "```"
    ) {
      // The resident end-of-document row commits on Enter like the design
      // add-input; Shift+Enter still inserts a newline.
      if (newBlock.trim()) {
        event.preventDefault();
        addBlock(true);
        return;
      }
      event.preventDefault();
      return;
    }
    if (!prefs.mdShortcuts) return;
    const trimmed = newBlock.trim();
    if (event.key === "Enter" && trimmed === "---") {
      event.preventDefault();
      const insertPos = newBlockAt === null ? blocks.length : newBlockAt + 1;
      insertBlocksAt(insertPos, ["---"]);
      setNewBlockAt(insertPos);
      setFocusRequest({ target: "new", start: 0, end: 0 });
      return;
    }
    if (event.key === "Enter" && trimmed === "```") {
      event.preventDefault();
      const insertPos = newBlockAt === null ? blocks.length : newBlockAt + 1;
      insertStructuralBlock(insertPos, "```\n\n```", { start: 3, end: 3 });
      return;
    }
    if (event.key === " ") {
      const conversions: Record<string, string> = {
        "#": "# ",
        "##": "## ",
        "###": "### ",
        "-": "- ",
        "*": "- ",
        "+": "- ",
        ">": "> ",
        "[]": "- [ ] ",
        "[ ]": "- [ ] ",
        "- [ ]": "- [ ] ",
        "1.": "1. ",
      };
      const next = conversions[trimmed];
      if (!next) return;
      event.preventDefault();
      const insertPos = newBlockAt === null ? blocks.length : newBlockAt + 1;
      insertBlocksAt(insertPos, [next]);
      setEditingBlock(insertPos);
      setSimpleSessionKey((value) => value + 1);
      setSimpleInitialFocus({ offset: next.length });
    }
  }

  function insertFullSourceText(text: string) {
    const textarea = sourceRef.current;
    if (!textarea) return;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const next = `${textarea.value.slice(0, start)}${text}${textarea.value.slice(end)}`;
    applyDiscreteBody(next);
    const caret = start + text.length;
    requestAnimationFrame(() => {
      textarea.focus();
      textarea.setSelectionRange(caret, caret);
    });
  }

  function insertSourceSymbol(text: string) {
    if (sourceEditingBlock !== null) {
      sourceInsertSeqRef.current += 1;
      setSourceInsertRequest({ text, seq: sourceInsertSeqRef.current });
      return;
    }
    if (sourceMode) insertFullSourceText(text);
  }

  function handleSourceSymbolTab() {
    if (sourceEditingBlock !== null) {
      sourceInsertSeqRef.current += 1;
      setSourceInsertRequest({ action: "tab", seq: sourceInsertSeqRef.current });
      return;
    }
    if (sourceMode) insertFullSourceText("  ");
  }

  function handleSourceSymbolDone() {
    if (sourceEditingBlock !== null) {
      commitSourceEdit(sourceDraft);
      return;
    }
    if (sourceMode) setSourceMode(false);
  }

  const endNewBlock = newBlockAt === null || newBlockAt >= blocks.length - 1;
  const renderNewBlockEditor = (endRow: boolean) => (
    <div className={cn("add-block", "new-block-editor", endRow && "add-block-end")}>
      <textarea
        ref={newBlockRef}
        className={cn("block-editor", endRow && "add-input")}
        value={newBlock}
        autoFocus={!endRow || newBlockAt !== null}
        onFocus={() => {
          if (endRow && newBlockAt === null) setNewBlockAt(blocks.length - 1);
        }}
        onChange={(e) => handleNewBlockInput(e.target.value)}
        onMouseUp={(e) => { detectCompletion("new", e); trackTextareaSelection("new", e); }}
        onKeyUp={(e) => { detectCompletion("new", e); trackTextareaSelection("new", e); }}
        onSelect={() => trackTextareaSelection("new")}
        onKeyDown={(e) => handleNewBlockKeyDown(e, endRow)}
        onPaste={handleNewBlockPaste}
        onBlur={(event) => {
          if ((event.relatedTarget as Element | null)?.closest?.(".slash-pop")) return;
          if (newBlock.trim() === "") setNewBlockAt(null);
          closeSlash();
        }}
        placeholder={
          endRow
            ? tr(lang, "输入 / 打开命令菜单，或直接开始写…", "Type / for commands, or just start writing…")
            : tr(lang, "输入内容；输入 / 打开块类型", "Type here; type / for block types")
        }
        data-ph={tr(lang, "输入 / 打开命令菜单，或直接开始写…", "Type / for commands, or just start writing…")}
        spellCheck={prefs.spellcheck}
        aria-label={tr(lang, "新块", "New block")}
        rows={endRow ? 1 : 3}
      />
      {!endRow && (
        <div className="add-block-actions">
          <button type="button" className="btn btn-primary btn-xs" onClick={() => addBlock()}>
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
      )}
    </div>
  );
  const newBlockEditor = newBlockAt !== null && !endNewBlock && renderNewBlockEditor(false);

  const wikiTargets = useMemo(() => {
    const set = new Set<string>();
    for (const item of allNotes) {
      set.add(item.title.toLowerCase());
      set.add(item.path.replace(/\.md$/i, "").toLowerCase());
      set.add((item.path.split("/").pop() ?? "").replace(/\.md$/i, "").toLowerCase());
      for (const alias of item.aliases ?? []) set.add(alias.toLowerCase());
    }
    return set;
  }, [allNotes]);
  const isWikiResolved = useCallback(
    (target: string) => wikiTargets.has(target.trim().toLowerCase()),
    [wikiTargets],
  );
  const hasCover = prefs.showCover && cover.trim() !== "";
  const coverEditor = coverEditOpen && (
    <AnchoredPortal
      className="cover-edit"
      role="dialog"
      ariaLabel={tr(lang, "封面", "Cover")}
      align={hasCover ? "end" : "start"}
      alignOffset={hasCover ? -16 : 0}
      onAnchorLost={() => setCoverEditOpen(false)}
    >
      <div className="cover-presets" role="group" aria-label={tr(lang, "预制封面", "Preset covers")}>
        {COVER_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className={cn("cover-preset", cover === `preset:${preset.id}` && "active")}
            style={{ background: preset.background }}
            title={tr(lang, preset.zh, preset.en)}
            aria-label={tr(lang, preset.zh, preset.en)}
            onClick={() => {
              setCover(`preset:${preset.id}`);
              setCoverEditOpen(false);
            }}
          />
        ))}
        <button
          type="button"
          className="cover-preset cover-preset-random"
          title={tr(lang, "随机封面", "Random cover")}
          aria-label={tr(lang, "随机封面", "Random cover")}
          onClick={() => {
            setCover(`preset:${randomCoverPreset().id}`);
            setCoverEditOpen(false);
          }}
        >
          🎲
        </button>
      </div>
      <input
        className="cover-edit-input"
        value={coverDraft}
        autoFocus
        onChange={(e) => setCoverDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            setCover(coverDraft.trim());
            setCoverEditOpen(false);
          }
          if (e.key === "Escape") setCoverEditOpen(false);
        }}
        placeholder={tr(lang, "附件路径或图片链接", "Attachment path or image URL")}
        aria-label={tr(lang, "封面路径", "Cover path")}
      />
      {attachments.some((item) => item.kind === "image") && (
        <div className="cover-edit-list">
          {attachments
            .filter((item) => item.kind === "image")
            .slice(0, 8)
            .map((item) => (
              <button
                key={item.path}
                type="button"
                className="cover-edit-item mono"
                onClick={() => {
                  setCover(item.path);
                  setCoverEditOpen(false);
                }}
              >
                {item.path}
              </button>
            ))}
        </div>
      )}
      <div className="cover-edit-actions">
        <button
          type="button"
          className="btn btn-primary btn-xs"
          onClick={() => {
            setCover(coverDraft.trim());
            setCoverEditOpen(false);
          }}
        >
          {tr(lang, "确定", "Apply")}
        </button>
        <button type="button" className="btn btn-ghost btn-xs" onClick={() => setCoverEditOpen(false)}>
          {tr(lang, "取消", "Cancel")}
        </button>
      </div>
    </AnchoredPortal>
  );

  // Toggle-heading fold (§6): view state only; blocks under a folded
  // heading (until the next heading of the same or higher level) hide.
  const headingFoldKeys = (() => {
    const items = parsedBlocks.map((block) => {
      if (block.kind !== "heading") return { level: -1, text: "" };
      const match = block.source.match(/^(#{1,6})\s+(.*)$/);
      return { level: match ? match[1].length : 1, text: match?.[2] ?? block.source };
    });
    const occurrences = foldOccurrences(items);
    return items.map((item, i) =>
      item.level > 0 ? `h:${foldKey(item.level, item.text, occurrences[i])}` : null,
    );
  })();
  const foldHidden = (() => {
    const hidden = new Set<number>();
    let foldLevel: number | null = null;
    parsedBlocks.forEach((block, i) => {
      if (block.kind === "heading") {
        const level = (block.source.match(/^(#{1,6})\s/)?.[1].length ?? 1) as number;
        if (foldLevel !== null && level <= foldLevel) foldLevel = null;
        if (foldLevel !== null) {
          hidden.add(i);
          return;
        }
        const key = headingFoldKeys[i];
        if (key && folded.has(key)) foldLevel = level;
        return;
      }
      if (foldLevel !== null) hidden.add(i);
    });
    return hidden;
  })();
  const headingHasSection = parsedBlocks.map((block, i) => {
    if (block.kind !== "heading") return false;
    const level = block.source.match(/^(#{1,6})\s/)?.[1].length ?? 1;
    for (let j = i + 1; j < parsedBlocks.length; j += 1) {
      const later = parsedBlocks[j];
      if (
        later.kind === "heading" &&
        (later.source.match(/^(#{1,6})\s/)?.[1].length ?? 1) <= level
      ) {
        return false;
      }
      return true;
    }
    return false;
  });
  const inSelectedRange = (index: number) =>
    selectedRange !== null &&
    index >= Math.min(selectedRange.anchor, selectedRange.focus) &&
    index <= Math.max(selectedRange.anchor, selectedRange.focus);

  return (
    <div className="editor-view">
      <div className={cn("page-actions", (dirty || sourceMode || saveState === "error") && "pinned")}>
        <button
          type="button"
          className={cn("btn btn-ghost btn-xs", propsOpen && "active")}
          onClick={() => setPropsOpen((v) => !v)}
          aria-expanded={propsOpen}
        >
          <SlidersHorizontal className="size-3.5" />
          {tr(lang, "属性", "Properties")}
        </button>
        <button type="button" className="btn btn-ghost btn-xs" onClick={onOpenHistory}>
          <History className="size-3.5" />
          {tr(lang, "历史", "History")}
        </button>
        <button
          type="button"
          className={cn("btn btn-ghost btn-xs", effectiveSource && "active")}
          aria-pressed={effectiveSource}
          onClick={() => {
            commitPendingSourceDraft();
            if (effectiveSource) {
              // Guarded source mode: one click must land in the block
              // editor (override + source off), not toggle source on
              // underneath the guard and appear to do nothing.
              setGuardOverride(true);
              setSourceMode(false);
            } else {
              finishSimpleSession();
              setEditingBlock(null);
              setSourceEditingBlock(null);
              setNewBlockAt(null);
              setSelectedBlock(null);
              setActionConvertOpen(false);
              closeSlash();
              setSourceMode(true);
            }
          }}
        >
          <FileCode2 className="size-3.5" />
          {effectiveSource ? tr(lang, "块编辑", "Blocks") : tr(lang, "源码模式", "Source")}
        </button>
        <button
          type="button"
          className={cn("btn btn-ghost btn-xs", legacyEditor && "active")}
          title={tr(lang, "旧块编辑器（迁移双跑）", "Legacy block editor (migration dual-run)")}
          onClick={() =>
            setLegacyEditor((value) => {
              window.localStorage.setItem("mica:legacy-editor", value ? "0" : "1");
              return !value;
            })
          }
        >
          {tr(lang, "旧编辑器", "Legacy")}
        </button>
        {onToggleRight && (
          <button
            type="button"
            className={cn("btn btn-ghost btn-xs", rightOpen && "active")}
            onClick={onToggleRight}
            aria-pressed={!!rightOpen}
            aria-expanded={!!rightOpen}
          >
            <PanelRight className="size-3.5" />
            {tr(lang, "右侧面板", "Right panel")}
          </button>
        )}
        {saveState === "error" && !conflict && (
          <button type="button" className="btn btn-outline btn-xs save-retry" onClick={() => void save()}>
            {tr(lang, "重试保存", "Retry save")}
          </button>
        )}
      </div>

      <div className="editor-scroll" ref={editorScrollRef}>
        {hasCover && (
          <div className="cover">
            {coverPreset ? (
              <div className="cover-preset-bg" style={{ background: coverPreset.background }} aria-hidden="true" />
            ) : (
              <img src={coverSrc} alt="" onError={(e) => ((e.target as HTMLImageElement).style.display = "none")} />
            )}
            <div className="cover-actions">
              <button
                type="button"
                className="btn btn-xs"
                onClick={() => {
                  setCoverDraft(cover);
                  setCoverEditOpen((v) => !v);
                }}
              >
                {tr(lang, "更换封面", "Change cover")}
              </button>
              <button type="button" className="btn btn-xs" onClick={() => setCover("")}>
                {tr(lang, "移除", "Remove")}
              </button>
            </div>
            {coverEditor}
          </div>
        )}
        <article
          className={cn("editor-page", hasCover && "has-cover")}
          style={{ maxWidth: prefs.pageWidth === "narrow" ? 680 : prefs.pageWidth === "wide" ? 920 : 780 }}
        >
          {!hasCover && prefs.showCover && (
            <div className="cover-add-wrap">
              <button
                type="button"
                className="btn btn-ghost btn-xs cover-add"
                onClick={() => {
                  setCoverDraft(cover);
                  setCoverEditOpen((v) => !v);
                }}
              >
                <ImagePlus className="size-3.5" />
                {tr(lang, "添加封面", "Add cover")}
              </button>
              {coverEditor}
            </div>
          )}

          <div className="editor-head">
            <div className="page-icon">
              <button
                type="button"
                className="page-icon-input page-icon-button"
                aria-label={tr(lang, "页面图标", "Page icon")}
                aria-expanded={iconEditOpen}
                title={tr(lang, "更换图标", "Change icon")}
                onClick={() => setIconEditOpen((v) => !v)}
              >
                {icon || "🪨"}
              </button>
              {iconEditOpen && (
                <AnchoredPortal
                  className="icon-edit"
                  role="dialog"
                  ariaLabel={tr(lang, "选择图标", "Choose icon")}
                  align="start"
                  onAnchorLost={() => setIconEditOpen(false)}
                >
                  <EmojiPicker
                    lang={lang}
                    value={icon}
                    onPick={(emoji) => {
                      setIcon(emoji);
                      setIconEditOpen(false);
                    }}
                    onRemove={() => {
                      setIcon("");
                      setIconEditOpen(false);
                    }}
                  />
                </AnchoredPortal>
              )}
            </div>
            <textarea
              ref={titleInputRef}
              className="title-input"
              value={title}
              rows={1}
              onChange={(e) => setTitle(e.target.value.replace(/\n/g, ""))}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  if (!sourceMode) {
                    setNewBlockAt(blocks.length - 1);
                    setFocusRequest({ target: "new", start: newBlock.length, end: newBlock.length });
                  }
                }
              }}
              placeholder={tr(lang, "无标题", "Untitled")}
              aria-label={tr(lang, "标题", "Title")}
            />
          </div>
          <button
            type="button"
            className="props-toggle"
            aria-expanded={propsOpen}
            aria-controls="page-props"
            onClick={() => setPropsOpen((v) => !v)}
          >
            <SlidersHorizontal className="size-3.5" />
            <span>{tr(lang, "属性 · 别名 / 标签 / 源文件", "Properties · aliases / tags / source")}</span>
            <ChevronRight className="size-3.5 props-toggle-chev" />
          </button>
          {propsOpen && (
            <div className="props" id="page-props">
              <div className="prop-row">
                <span className="prop-label">
                  <AtSign className="size-3.5" />
                  {tr(lang, "别名", "Aliases")}
                </span>
                <div className="prop-values">
                  {aliases.length === 0 && (
                    <span className="prop-empty">{tr(lang, "暂无别名", "No aliases")}</span>
                  )}
                  {aliases.map((alias) => (
                    <span key={alias} className="tag-chip alias-chip">
                      <button
                        type="button"
                        className="alias-copy"
                        title={tr(lang, `点击复制双链 [[${alias}]]`, `Copy [[${alias}]]`)}
                        onClick={() => {
                          void navigator.clipboard?.writeText(`[[${alias}]]`).then(
                            () => onToast(tr(lang, "别名双链已复制", "Alias link copied"), "success"),
                            () => onToast(tr(lang, "无法访问剪贴板", "Clipboard unavailable"), "error"),
                          );
                        }}
                      >
                        {alias}
                      </button>
                      <button type="button" onClick={() => setAliases((list) => list.filter((item) => item !== alias))} aria-label={tr(lang, "移除别名", "Remove alias")}>
                        <X className="size-3" />
                      </button>
                    </span>
                  ))}
                  <input
                    className="prop-input prop-add"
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
                    placeholder={tr(lang, "+ 添加别名", "+ Add alias")}
                    aria-label={tr(lang, "添加别名", "Add alias")}
                  />
                </div>
              </div>
              <div className="prop-row">
                <span className="prop-label">
                  <Tag className="size-3.5" />
                  {tr(lang, "标签", "Tags")}
                </span>
                <div className="prop-values">
                  {tags.map((tag) => (
                    <span key={tag} className="tag-chip">
                      <button type="button" className="alias-copy" onClick={() => onOpenTag(tag)}>
                        #{tag}
                      </button>
                      <button type="button" onClick={() => setTags((list) => list.filter((item) => item !== tag))} aria-label={tr(lang, "移除标签", "Remove tag")}>
                        <X className="size-3" />
                      </button>
                    </span>
                  ))}
                  <input
                    className="prop-input prop-add"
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
                    placeholder={tr(lang, "+ 添加", "+ Add")}
                    aria-label={tr(lang, "添加标签", "Add tag")}
                  />
                </div>
              </div>
              <div className="prop-row">
                <span className="prop-label">
                  <FileText className="size-3.5" />
                  {tr(lang, "源文件", "Source file")}
                </span>
                <div className="prop-values">
                  <span className="mono prop-path">{note.path}</span>
                  <button
                    type="button"
                    className="prop-copy"
                    title={tr(lang, "复制路径", "Copy path")}
                    aria-label={tr(lang, "复制路径", "Copy path")}
                    onClick={() => {
                      void navigator.clipboard?.writeText(note.path).then(
                        () => onToast(tr(lang, "已复制源文件路径", "Source path copied"), "success"),
                        () => onToast(tr(lang, "无法访问剪贴板", "Clipboard unavailable"), "error"),
                      );
                    }}
                  >
                    <Copy className="size-3.5" />
                  </button>
                </div>
              </div>
              <div className="prop-row">
                <span className="prop-label">
                  <Clock className="size-3.5" />
                  {tr(lang, "更新时间", "Updated")}
                </span>
                <div className="prop-values">
                  <span
                    className="prop-time"
                    title={`created ${note.created ?? ""} · updated ${note.updated ?? ""}`}
                  >
                    {formatDisplay(note.updated, prefs)}（{formatDateTime(note.updated, prefs)}）
                    {" · "}
                    {tr(lang, "创建于", "Created")} {formatDate(note.created, prefs)}
                  </span>
                </div>
              </div>
            </div>
          )}
          <div className="props-sep" aria-hidden="true" />
          {guarded && (
            <div className="guard-banner" role="note">
              <span>
                {tr(
                  lang,
                  `此笔记含块编辑会损坏的构造（${guardHits.map((hit) => hit.zh).join("、")}），已在源码模式打开。`,
                  `This note contains constructs block editing would corrupt (${guardHits.map((hit) => hit.en).join(", ")}); opened in source mode.`,
                )}
              </span>
              <button
                type="button"
                className="btn btn-outline btn-xs"
                onClick={() => {
                  setGuardOverride(true);
                  setSourceMode(false);
                }}
              >
                {tr(lang, "仍用块编辑", "Use block editor anyway")}
              </button>
            </div>
          )}
          {effectiveSource ? (
            <textarea
              ref={sourceRef}
              className="source-editor"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              onMouseUp={(e) => detectCompletion("source", e)}
              onKeyUp={(e) => detectCompletion("source", e)}
              spellCheck={prefs.spellcheck}
              aria-label={tr(lang, "Markdown 源码", "Markdown source")}
            />
          ) : !legacyEditor ? (
            <Suspense fallback={<div className="tiptap-wrap" style={{ minHeight: 240 }} />}>
            <TiptapEditor
              lang={lang}
              prefs={prefs}
              notePath={note.path}
              value={body}
              allNotes={allNotes}
              attachments={attachments}
              onChange={setBody}
              onWiki={onWiki}
              onOpenTag={onOpenTag}
              isWikiResolved={isWikiResolved}
              uploadFiles={async (files) => {
                const result = await apiClient.uploadAttachments(files);
                return result.files?.map((file) => file.path) ?? [result.path];
              }}
              onToast={onToast}
            />
            </Suspense>
          ) : (
            <div className="blocks">
              {newBlockAt === -1 && newBlockEditor}
              {blocks.map((block, index) => {
                const meta = parsedBlocks[index];
                const headingKey = headingFoldKeys[index];
                const headingFolded = Boolean(headingKey && folded.has(headingKey));
                const hasFoldableHeading = headingHasSection[index];
                return (
                <div key={`${note.path}-${index}`}>
                  <BlockShell
                    index={index}
                    kind={meta?.kind ?? "paragraph"}
                    lang={lang}
                    showHandle={!isNarrow}
                    state={{
                      editing: editingBlock === index,
                      sourceEditing: sourceEditingBlock === index,
                      selected: selectedBlock === index || inSelectedRange(index),
                      dragging: draggingBlock === index,
                      touchDragging: touchDrag?.fromIndex === index,
                      dropBefore: dropIndicator?.index === index && dropIndicator.position === "before",
                      dropAfter: dropIndicator?.index === index && dropIndicator.position === "after",
                      menuOpen: blockMenu === index,
                      hidden: foldHidden.has(index) && editingBlock !== index && sourceEditingBlock !== index,
                    }}
                    sourceChip={
                      meta && isStructuralKind(meta.kind) && meta.kind !== "table" && !hasBlockTools(block) && sourceEditingBlock !== index
                        ? tr(lang, "源码编辑", "Edit source")
                        : null
                    }
                    overlay={
                      hasFoldableHeading && headingKey ? (
                        <button
                          type="button"
                          className="block-fold-btn"
                          aria-expanded={!headingFolded}
                          aria-label={tr(lang, headingFolded ? "展开标题下内容" : "折叠标题下内容", headingFolded ? "Expand section" : "Collapse section")}
                          title={tr(lang, headingFolded ? "展开" : "折叠", headingFolded ? "Expand" : "Collapse")}
                          onClick={(event) => {
                            event.stopPropagation();
                            toggleFold(headingKey);
                          }}
                          onPointerDown={(event) => event.stopPropagation()}
                        >
                          {headingFolded ? <ChevronRight className="size-3.5" /> : <ChevronDown className="size-3.5" />}
                        </button>
                      ) : undefined
                    }
                    menuEntries={blockMenuEntries(index)}
                    onAddBlock={(above) => (above ? openNewBlockBefore(index) : openNewBlockAfter(index))}
                    onGripPointerDown={(event) => startBlockDrag(event, index)}
                    onGripPointerUp={() => {
                      const drag = dragRef.current;
                      if (drag && !drag.moved) {
                        dragRef.current = null;
                        dropRef.current = null;
                        setDraggingBlock(null);
                        setDropIndicator(null);
                      }
                    }}
                    suppressGripClick={() => suppressBlockClick.current}
                    onMenuContext={() => captureMenuContext(index)}
                    onMenuOpenChange={(open) => setBlockMenu(open ? index : null)}
                    onRowClick={(event) => handleBlockClick(event, index)}
                    onRowPointerDown={(event) => handleBlockPointerDown(event, index)}
                  >
                    {sourceEditingBlock === index ? (
                      <SourceEditor
                        key={`src-${note.path}-${index}-${sourceSessionKey}`}
                        value={sourceDraft}
                        onChange={setSourceDraft}
                        onCommit={commitSourceEdit}
                        lang={lang}
                        kind={meta?.kind}
                        initialSelection={sourceSelection}
                        showHeader
                        minHeight={meta?.kind === "table" ? 120 : 96}
                        onTextarea={(el) => {
                          activeSourceRef.current = el;
                        }}
                        insertRequest={sourceInsertRequest}
                        onDeleteBlock={() => deleteCurrentSimpleBlock(index)}
                      />
                    ) : meta?.kind === "table" ? (
                      <TableBlockEditor
                        source={block}
                        lang={lang}
                        spellCheck={prefs.spellcheck}
                        onChangeSource={(source, options) => handleTableChange(index, source, options)}
                        onEditSessionStart={handleTableSessionStart}
                        onEditSessionEnd={handleTableSessionEnd}
                        onRequestSourceEdit={() => enterSourceEdit(index)}
                        onRequestBlockMenu={(anchor) => {
                          captureMenuContext(index);
                          // Replay contextmenu on the BlockShell row (same
                          // mechanism as the grip) once the table menu closed.
                          window.setTimeout(() => {
                            document
                              .querySelector<HTMLElement>(`[data-block-row="${index}"]`)
                              ?.dispatchEvent(
                                new MouseEvent("contextmenu", {
                                  bubbles: true,
                                  cancelable: true,
                                  clientX: anchor.x,
                                  clientY: anchor.y,
                                  button: 2,
                                }),
                              );
                          }, 0);
                        }}
                        onWiki={onWiki}
                        onTag={onOpenTag}
                        isWikiResolved={isWikiResolved}
                      />
                    ) : editingBlock === index && meta && simpleKindOf(meta.kind) ? (
                      <SimpleBlockEditor
                        key={`simple-${note.path}-${index}-${simpleSessionKey}`}
                        block={block}
                        kind={simpleKindOf(meta.kind) as SimpleKind}
                        lang={lang}
                        prefs={prefs}
                        notePath={note.path}
                        folded={folded}
                        onToggleFold={toggleFold}
                        initialFocus={simpleInitialFocus}
                        canMergePrev={index > 0 && Boolean(simpleKindOf(parsedBlocks[index - 1].kind))}
                        onChangeSource={(source) => handleSimpleChangeSource(index, source)}
                        onReplace={(sources, focus) => replaceCurrentWithSources(index, sources, focus)}
                        onMergePrev={(text) => mergeCurrentWithPrev(index, text)}
                        onSlashQuery={(query, element) => openSlash("block", query, index, element)}
                        onSlashClose={() => {
                          if (slashMenu?.anchor === "block" && slashMenu.blockIndex === index) closeSlash();
                        }}
                        onSlashKey={(event) => handleSlashKey(event, "block")}
                        onCompletion={(info, element) => {
                          const rect = element.getBoundingClientRect();
                          setCompletion({
                            ...info,
                            x: Math.max(8, Math.min(rect.left + 24, window.innerWidth - 288)),
                            y: Math.min(window.innerHeight - 250, rect.bottom + 6),
                            target: "simple",
                          });
                        }}
                        onCompletionClose={() => {
                          if (completion?.target === "simple") setCompletion(null);
                        }}
                        onDone={() => {
                          if (editingBlockRef.current === index && simpleSessionRef.current === simpleSessionKey) {
                            finishSimpleEdit();
                          }
                        }}
                        onEscape={() => {
                          if (editingBlockRef.current === index && simpleSessionRef.current === simpleSessionKey) {
                            finishSimpleEdit();
                            selectBlock(index);
                          }
                        }}
                        onConvertStructural={(source, selection) => {
                          finishSimpleSession();
                          replaceBlockWithSource(index, source, selection);
                        }}
                        onDeleteEmpty={() => deleteCurrentSimpleBlock(index)}
                        insertRequest={simpleInsertRequest}
                      />
                    ) : (
                      <BlockContent
                        block={block}
                        blockIndex={index}
                        blocks={blocks}
                        lang={lang}
                        folded={folded}
                        onToggleFold={toggleFold}
                        onDoubleClick={() => enterBlockEdit(index)}
                        onWiki={onWiki}
                        onTag={onOpenTag}
                        isWikiResolved={isWikiResolved}
                        onToggleTask={toggleTask}
                        onToast={onToast}
                        onChangeBlock={(updated) => replaceBlock(index, updated)}
                        onReplaceSpan={(count, updated) => replaceBlockSpan(index, count, updated)}
                        onSourceEdit={() => enterSourceEdit(index)}
                      />
                    )}
                  </BlockShell>
                  {newBlockAt === index && newBlockEditor}
                </div>
                );
              })}

              {endNewBlock && renderNewBlockEditor(true)}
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

      {isNarrow && selectedBlock !== null && editingBlock === null && sourceEditingBlock === null && !touchDrag && blockMenu === null && (
        <BodyPortal>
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
            onClick={() => {
              const index = selectedBlock;
              setSelectedBlock(null);
              setActionConvertOpen(false);
              enterSourceEdit(index);
            }}
          >
            <FileCode2 className="size-4" />
            <span>{tr(lang, "源码编辑", "Edit source")}</span>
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
        </BodyPortal>
      )}

      {isNarrow && actionConvertOpen && selectedBlock !== null && (
        <BodyPortal>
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
                {current && <Badge variant="secondary" className="badge ml-auto">{tr(lang, "当前", "Current")}</Badge>}
              </button>
            );
          })}
        </div>
        </BodyPortal>
      )}

      {isPhone && legacyEditor && sourceEditingBlock === null && !effectiveSource && (
        <BodyPortal>
        <div className="editor-mobile-toolbar" role="toolbar" aria-label={tr(lang, "编辑工具栏", "Editor toolbar")}>
          <button type="button" onPointerDown={(event) => event.preventDefault()} onClick={() => insertToolbarItem("h2")}>
            <Heading2 className="size-4" />
            <span>{tr(lang, "标题", "Heading")}</span>
          </button>
          <button type="button" onPointerDown={(event) => event.preventDefault()} onClick={() => insertToolbarItem("todo")}>
            <CheckSquare className="size-4" />
            <span>{tr(lang, "待办", "To-do")}</span>
          </button>
          <button type="button" onPointerDown={(event) => event.preventDefault()} onClick={() => insertToolbarItem("wikilink")}>
            <Link className="size-4" />
            <span>{tr(lang, "双链", "Link")}</span>
          </button>
          <button type="button" onPointerDown={(event) => event.preventDefault()} onClick={() => insertToolbarItem("code")}>
            <Code className="size-4" />
            <span>{tr(lang, "代码", "Code")}</span>
          </button>
          <button type="button" onPointerDown={(event) => event.preventDefault()} onClick={() => insertToolbarItem("table")}>
            <Table2 className="size-4" />
            <span>{tr(lang, "表格", "Table")}</span>
          </button>
          <button
            type="button"
            onPointerDown={(event) => event.preventDefault()}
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
        </BodyPortal>
      )}

      {isNarrow && (sourceEditingBlock !== null || effectiveSource) && (
        <BodyPortal>
        <div
          className="source-symbolbar"
          role="toolbar"
          aria-label={tr(lang, "Markdown 符号", "Markdown symbols")}
          style={{ bottom: symbolBarBottom }}
        >
          {["|", "-", "```", "$", ">", "#", "[[", "]]", "(", ")", "\\", "/", "*"].map((symbol) => (
            <button
              key={symbol}
              type="button"
              className="symbol-btn mono"
              aria-label={tr(lang, `插入 ${symbol}`, `Insert ${symbol}`)}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => insertSourceSymbol(symbol)}
            >
              {symbol}
            </button>
          ))}
          <button
            type="button"
            className="symbol-btn wide"
            onPointerDown={(event) => event.preventDefault()}
            onClick={handleSourceSymbolTab}
          >
            {tr(lang, "跳格", "Next cell")}
          </button>
          <button
            type="button"
            className="symbol-btn wide done"
            onPointerDown={(event) => event.preventDefault()}
            onClick={handleSourceSymbolDone}
          >
            {tr(lang, "完成", "Done")}
          </button>
        </div>
        </BodyPortal>
      )}

      {touchDrag && (
        <BodyPortal>
        <div
          className="touch-block-ghost"
          style={{ left: touchDrag.x, top: touchDrag.y }}
        >
          {blockPlainText(blocks[touchDrag.fromIndex] ?? "").slice(0, 120) || tr(lang, "空块", "Empty block")}
        </div>
        </BodyPortal>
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

      {selRender && (
        <BodyPortal>
        <div
          className={cn("sel-toolbar", "open", selRender.below && "below", selRenderLink && "link-mode", !selectionMenu && "closing")}
          style={{ left: selRender.x, top: selRender.y }}
          role="toolbar"
          aria-label={tr(lang, "选中文本格式", "Selection formatting")}
          onMouseDown={(event) => {
            if (!(event.target as Element).closest("input")) event.preventDefault();
          }}
        >
          {selRenderLink ? (
            <>
              <Link className="size-3.5 sel-link-ic" style={{ "--i": 0 } as React.CSSProperties} />
              <input
                autoFocus
                type="url"
                value={selLinkUrl}
                onChange={(event) => setSelLinkUrl(event.target.value)}
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (event.key === "Enter") { event.preventDefault(); applySelLink(); }
                  else if (event.key === "Escape") { event.preventDefault(); cancelSelLink(); }
                }}
                placeholder={tr(lang, "粘贴链接 https://…", "Paste link https://…")}
                aria-label={tr(lang, "链接地址", "Link URL")}
                style={{ "--i": 1 } as React.CSSProperties}
              />
              <button type="button" onClick={applySelLink} style={{ "--i": 2 } as React.CSSProperties}>
                {tr(lang, "确定", "Apply")}
              </button>
              <button
                type="button"
                title={tr(lang, "取消", "Cancel")}
                aria-label={tr(lang, "取消", "Cancel")}
                onClick={cancelSelLink}
                style={{ "--i": 3 } as React.CSSProperties}
              >
                <X className="size-3.5" />
              </button>
            </>
          ) : selRender.active.code ? (
            <>
              <button
                type="button"
                title={tr(lang, "复制", "Copy")}
                aria-label={tr(lang, "复制", "Copy")}
                style={{ "--i": 0 } as React.CSSProperties}
                onClick={() => writeClipboard(selRender.text, tr(lang, "已复制选中文本", "Selection copied"))}
              >
                <Copy className="size-3.5" />
              </button>
              <button
                type="button"
                title={tr(lang, "移除行内代码", "Remove inline code")}
                aria-label={tr(lang, "移除行内代码", "Remove inline code")}
                className="on"
                style={{ "--i": 1 } as React.CSSProperties}
                onClick={() => toggleSelFormat("code", "`", "`")}
              >
                <Code className="size-3.5" />
              </button>
            </>
          ) : (
            <>
              {(
                [
                  ["bold", "**", "**", tr(lang, "加粗", "Bold"), <Bold key="i" className="size-3.5" />],
                  ["italic", "*", "*", tr(lang, "斜体", "Italic"), <Italic key="i" className="size-3.5" />],
                  ["strike", "~~", "~~", tr(lang, "删除线", "Strikethrough"), <Strikethrough key="i" className="size-3.5" />],
                  ["code", "`", "`", tr(lang, "行内代码", "Inline code"), <Code key="i" className="size-3.5" />],
                ] as [SelFormat, string, string, string, React.ReactNode][]
              ).map(([format, open, close, label, icon], index) => (
                <button
                  key={format}
                  type="button"
                  title={label}
                  aria-label={label}
                  aria-pressed={selRender.active[format]}
                  className={cn(selRender.active[format] && "on")}
                  style={{ "--i": index } as React.CSSProperties}
                  onClick={() => toggleSelFormat(format, open, close)}
                >
                  {icon}
                </button>
              ))}
              <span className="sel-sep" style={{ "--i": 4 } as React.CSSProperties} />
              <button
                type="button"
                title={tr(lang, "链接", "Link")}
                aria-label={tr(lang, "链接", "Link")}
                aria-pressed={selRender.active.link}
                className={cn(selRender.active.link && "on")}
                style={{ "--i": 5 } as React.CSSProperties}
                onClick={() => toggleSelFormat("link", "[", "]()")}
              >
                <Link className="size-3.5" />
              </button>
              <button
                type="button"
                title={tr(lang, "双链", "Wiki link")}
                aria-label={tr(lang, "双链", "Wiki link")}
                aria-pressed={selRender.active.wikilink}
                className={cn(selRender.active.wikilink && "on")}
                style={{ "--i": 6 } as React.CSSProperties}
                onClick={() => toggleSelFormat("wikilink", "[[", "]]")}
              >
                <span className="mono sel-wiki">[[ ]]</span>
              </button>
              <button
                type="button"
                title={tr(lang, "高亮", "Highlight")}
                aria-label={tr(lang, "高亮", "Highlight")}
                aria-pressed={selRender.active.highlight}
                className={cn(selRender.active.highlight && "on")}
                style={{ "--i": 7 } as React.CSSProperties}
                onClick={() => toggleSelFormat("highlight", "==", "==")}
              >
                <Highlighter className="size-3.5" />
              </button>
              <button
                type="button"
                title={tr(lang, "行内公式", "Inline math")}
                aria-label={tr(lang, "行内公式", "Inline math")}
                aria-pressed={selRender.active.math}
                className={cn(selRender.active.math && "on")}
                style={{ "--i": 8 } as React.CSSProperties}
                onClick={() => toggleSelFormat("math", "$", "$")}
              >
                <Sigma className="size-3.5" />
              </button>
              {selRender.active.link && (
                <button
                  type="button"
                  title={tr(lang, "移除链接", "Remove link")}
                  aria-label={tr(lang, "移除链接", "Remove link")}
                  style={{ "--i": 9 } as React.CSSProperties}
                  onClick={removeSelLink}
                >
                  <Unlink className="size-3.5" />
                </button>
              )}
              <span className="sel-sep" style={{ "--i": 10 } as React.CSSProperties} />
              <button
                type="button"
                title={tr(lang, "清除格式", "Clear formatting")}
                aria-label={tr(lang, "清除格式", "Clear formatting")}
                style={{ "--i": 11 } as React.CSSProperties}
                onClick={clearSelFormat}
              >
                <Eraser className="size-3.5" />
              </button>
            </>
          )}
        </div>
        </BodyPortal>
      )}

      {completion && (
        <BodyPortal>
        <div
          className="completion-menu"
          style={{ left: `clamp(8px, ${completion.x}px, calc(100vw - 288px))`, top: `clamp(8px, ${completion.y}px, calc(100dvh - 248px))` }}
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
        </BodyPortal>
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
  isWikiResolved,
  onToggleTask,
  onToast,
  onChangeBlock,
  folded,
  onToggleFold,
  onReplaceSpan,
  onSourceEdit,
}: {
  block: string;
  blockIndex: number;
  blocks: string[];
  lang: Lang;
  onDoubleClick: () => void;
  onWiki: (target: string, embed: boolean) => void;
  onTag: (tag: string) => void;
  isWikiResolved?: (target: string) => boolean;
  onToggleTask: (index: number, checked: boolean) => void;
  onToast: (text: string, tone?: "info" | "error" | "success") => void;
  onChangeBlock: (updated: string) => void;
  folded: Set<string>;
  onToggleFold: (key: string) => void;
  onReplaceSpan: (count: number, updated: string) => void;
  onSourceEdit: () => void;
}) {
  const lines = block.split("\n");
  const first = lines[0] ?? "";
  const handlers = { onWiki, onTag, isWikiResolved };
  // List fold view state (§7), keyed like the list editor so reading and
  // editing share the same folded items.
  const listFold = (items: { level: number; text: string }[]) => {
    const occurrences = foldOccurrences(items);
    const keys = items.map((item, i) => `l:${foldKey(item.level, item.text, occurrences[i])}`);
    const hasChildren = items.map(
      (item, i) => i + 1 < items.length && items[i + 1].level > item.level,
    );
    const hidden = new Set<number>();
    let foldLevel: number | null = null;
    items.forEach((item, i) => {
      if (foldLevel !== null && item.level <= foldLevel) foldLevel = null;
      if (foldLevel !== null) {
        hidden.add(i);
        return;
      }
      if (hasChildren[i] && folded.has(keys[i])) foldLevel = item.level;
    });
    return { keys, hasChildren, hidden };
  };
  const foldButton = (key: string) => {
    const isFolded = folded.has(key);
    return (
      <button
        type="button"
        className="list-fold-btn"
        aria-expanded={!isFolded}
        aria-label={tr(lang, isFolded ? "展开子项" : "折叠子项", isFolded ? "Expand children" : "Collapse children")}
        onClick={(event) => {
          event.stopPropagation();
          onToggleFold(key);
        }}
        onDoubleClick={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
      >
        {isFolded ? <ChevronRight className="size-3.5" /> : <ChevronDown className="size-3.5" />}
      </button>
    );
  };
  // Blocks with specific tools render through BlockTools, which extends
  // the generic template via BlockToolContext (batch 1 owns the chrome).
  if (hasBlockTools(block)) {
    return (
      <BlockToolContent
        block={block}
        nextBlock={blocks[blockIndex + 1]}
        handlers={handlers}
        ctx={{ lang, onChangeBlock, onReplaceSpan, onSourceEdit, onToast }}
      />
    );
  }
  if (/^\s*(?:---|\*\*\*|___)\s*$/.test(block)) {
    return <hr className="blk-divider" onDoubleClick={onDoubleClick} />;
  }
  if (
    lines.length >= 2 &&
    first.includes("|") &&
    /^\|?\s*:?-{3,}/.test((lines[1] ?? "").trim())
  ) {
    const header = splitTableRow(first);
    const aligns = splitTableRow(lines[1] ?? "").map((cell) => {
      const value = cell.trim();
      if (value.startsWith(":") && value.endsWith(":")) return "center" as const;
      if (value.endsWith(":")) return "right" as const;
      return "left" as const;
    });
    const bodyRows = lines
      .slice(2)
      .filter((line) => line.includes("|"))
      .map(splitTableRow);
    return (
      <div className="tbl-wrap" onDoubleClick={onDoubleClick}>
        <div className="tbl-head">
          <Table2 className="size-4" />
          <span>{tr(lang, "表格", "Table")}</span>
          <span className="tbl-head-sp" />
          <Badge variant="secondary" className="badge">{tr(lang, "Markdown 表格", "Markdown table")}</Badge>
        </div>
        <div className="tbl-scroll">
          <table className="md-table">
            <thead>
              <tr>
                {header.map((cell, index) => (
                  <th key={index} style={{ textAlign: aligns[index] ?? "left" }}>
                    {renderInline(cell, handlers, `th-${blockIndex}-${index}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {bodyRows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {header.map((_, cellIndex) => (
                    <td key={cellIndex} style={{ textAlign: aligns[cellIndex] ?? "left" }}>
                      {renderInline(row[cellIndex] ?? "", handlers, `td-${blockIndex}-${rowIndex}-${cellIndex}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }
  const heading = first.match(/^(#{1,6})\s+(.*)$/);
  if (heading) {
    const level = Math.min(6, Math.max(1, heading[1].length));
    const content = renderInline(heading[2], handlers, `h-${blockIndex}`);
    const rest = lines.slice(1).join("\n");
    const body = (
      <>
        {content}
        {rest && <span className="block-rest">{rest}</span>}
      </>
    );
    const props = {
      className: `blk-h${level}`,
      "data-heading-index": blockIndex,
      onDoubleClick,
    };
    if (level === 1) return <h1 {...props}>{content}</h1>;
    if (level === 2) return <h2 {...props}>{content}</h2>;
    if (level === 3) return <h3 {...props}>{body}</h3>;
    if (level === 4) return <h4 {...props}>{body}</h4>;
    if (level === 5) return <h5 {...props}>{body}</h5>;
    return <h6 {...props}>{body}</h6>;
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
    const fold = listFold(
      lines.map((line) => {
        const task = isTaskLine(line);
        return task
          ? { level: task.level, text: task.text }
          : { level: indentLevel(line), text: line.trim() };
      }),
    );
    return (
      <div className="blk-tasks" onDoubleClick={onDoubleClick}>
        {lines.map((line, i) => {
          const task = isTaskLine(line);
          if (!task) {
            if (fold.hidden.has(i)) return null;
            return (
              <p key={i} style={{ marginLeft: indentLevel(line) * 24 }}>
                {renderInline(line.trim(), handlers, `t-${blockIndex}-${i}`)}
              </p>
            );
          }
          const taskIndex = baseIndex + taskOffset;
          taskOffset += 1;
          if (fold.hidden.has(i)) return null;
          return (
            <div
              key={i}
              className={cn("task-line", task.checked && "done")}
              data-level={task.level}
              style={{ marginLeft: task.level * 24 }}
            >
              {fold.hasChildren[i] && foldButton(fold.keys[i])}
              <Checkbox
                className={cn("task-box", task.checked && "done")}
                checked={task.checked}
                aria-label={tr(lang, "切换待办状态", "Toggle task")}
                onClick={(e) => e.stopPropagation()}
                onCheckedChange={(checked) => onToggleTask(taskIndex, checked === true)}
                onDoubleClick={(e) => e.stopPropagation()}
              />
              <span className="task-text">{renderInline(task.text, handlers, `t-${blockIndex}-${i}`)}</span>
            </div>
          );
        })}
      </div>
    );
  }
  if (/^\s*[-*+]\s+/.test(first) || /^\s*\d+\.\s+/.test(first)) {
    const fold = listFold(
      lines.map((line) => ({
        level: indentLevel(line),
        text: line.replace(/^\s*(?:[-*+]|\d+\.)\s+(?:\[[ xX]\]\s+)?/, ""),
      })),
    );
    return (
      <ul className="blk-list" onDoubleClick={onDoubleClick}>
        {lines.map((line, i) => {
          if (fold.hidden.has(i)) return null;
          const ordered = /^\s*\d+\.\s+/.test(line);
          const level = indentLevel(line);
          const text = line.replace(/^\s*(?:[-*+]|\d+\.)\s+/, "");
          return (
            <li
              key={i}
              className={cn(ordered && "ordered", `lvl-${level}`)}
              data-level={level}
              style={{ marginLeft: level * 24 }}
            >
              {fold.hasChildren[i] && foldButton(fold.keys[i])}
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
