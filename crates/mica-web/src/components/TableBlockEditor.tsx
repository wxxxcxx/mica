import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  Copy,
  Eraser,
  FileCode2,
  GripHorizontal,
  GripVertical,
  LayoutGrid,
  Plus,
  Table2,
  Trash2,
} from "lucide-react";
import type { Lang } from "@/lib/i18n";
import { tr } from "@/lib/i18n";
import { encodePath } from "@/lib/api";
import { formatMath } from "@/lib/math";
import { cn } from "@/lib/utils";
import {
  appendTableColumn,
  appendTableRow,
  clearTableColumn,
  clearTableRow,
  deleteTableColumn,
  deleteTableRow,
  duplicateTableColumn,
  duplicateTableRow,
  escapeTableCell,
  insertTableColumn,
  insertTableRow,
  moveTableColumn,
  moveTableRow,
  parseTable,
  serializeTable,
  setTableCell,
  setTableColumnAlign,
  tableColumnCount,
  type TableAlign,
  type TableModel,
} from "@/lib/table";
import { Badge } from "./ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import "./TableBlockEditor.css";

/**
 * Block-template host interface (base layer, batch 1).
 *
 * The generic block template owns the block handle, the generic block /
 * right-click menu, the selection floating menu, source-mode switching
 * and size-stable chrome. A specialized block editor (this table editor)
 * only implements its own tools and talks to the host through this
 * interface:
 *
 * - `onChangeSource(source, { discrete })`: `discrete: true` is one
 *   undo step (add/delete/move row or column, alignment, ...);
 *   `discrete: false` is live typing inside an edit session, coalesced
 *   by the host between `onEditSessionStart` / `onEditSessionEnd`.
 * - `onRequestSourceEdit`: ask the host to swap this block to Markdown
 *   source editing (the host owns that state; the table never does).
 * - `onRequestBlockMenu`: ask the host to open the generic block menu
 *   at an anchor point; table menus expose it as an extra entry.
 *
 * Selection-menu integration point: cells carry `data-mica-cell`,
 * `data-row` / `data-col` and the root carries `data-block-kind="table"`,
 * so the base selection layer can detect a selection inside one cell
 * without the table knowing about the floating menu.
 */
export type BlockChangeOptions = {
  /** True: one undo step. False/omitted: live edit inside a session. */
  discrete?: boolean;
};

export interface BlockTemplateHostProps {
  /** Markdown source of this block; the only truth. */
  source: string;
  lang: Lang;
  readOnly?: boolean;
  spellCheck?: boolean;
  onChangeSource: (source: string, options?: BlockChangeOptions) => void;
  onEditSessionStart?: () => void;
  onEditSessionEnd?: () => void;
  onRequestSourceEdit?: () => void;
  onRequestBlockMenu?: (anchor: { x: number; y: number }) => void;
}

export interface TableBlockEditorProps extends BlockTemplateHostProps {
  onWiki?: (target: string, embed: boolean) => void;
  onTag?: (tag: string) => void;
  isWikiResolved?: (target: string) => boolean;
}

type CellPos = { row: number; col: number };
type MenuKind = "row" | "column" | "cell";
type MenuState = CellPos & { kind: MenuKind; x: number; y: number };
type DragState = {
  kind: "row" | "column";
  from: number;
  to: number;
  /** Drop-line position inside the table body, in px. */
  line: { left: number; top: number; width: number; height: number } | null;
};

/* ------------------------------------------------------------------ */
/* Inline Markdown <-> cell DOM                                        */
/*                                                                     */
/* Cells are WYSIWYG: formatted inline Markdown stays formatted while  */
/* editing. The DOM is serialized back to inline Markdown on input.    */
/* Atomic tokens (wikilink, tag, math, image) keep their exact source  */
/* in `data-md` and are not text-editable inside.                      */
/* ------------------------------------------------------------------ */

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Display form of a raw text segment: `\|` -> `|`, `\\` -> `\`, `\<` -> `<`. */
function unescapeCellText(raw: string): string {
  return raw.replace(/\\([\\|<])/g, "$1");
}

/** Source form of edited text: escape `\`, `|`, and literal `<br>` typed as text. */
function escapeCellText(text: string): string {
  return text
    .replace(/\u00a0/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/<(\/?br\b)/gi, "\\<$1")
    .replace(/\n/g, "<br>");
}

type InlineContext = {
  isWikiResolved?: (target: string) => boolean;
};

const INLINE_PATTERN =
  /(<br\s*\/?>)|(!?\[\[[^\]]+\]\])|(!\[[^\]]*\]\([^)\s]+\))|(\[[^\]]+\]\([^)\s]+\))|(`[^`]+`)|(\*\*\*[^*]+\*\*\*)|(\*\*[^*]+\*\*)|(~~[^~]+~~)|(==[^=]+==)|(\*[^*]+\*)|((?<!\$)\$(?!\$)[^$\n]+?(?<!\$)\$(?!\$))|(#[^\s#]+)/g;

function safeHref(raw: string): string | null {
  const url = raw.trim();
  if (!url) return null;
  if (/^(https?:|mailto:|tel:|#|\/)/i.test(url)) return url;
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return null;
  return url;
}

function imageSrc(raw: string): string {
  const url = raw.trim();
  if (/^(https?:|data:image\/)/i.test(url)) return url;
  return `/api/asset/${encodePath(url)}`;
}

function atomicHtml(token: string, className: string, innerHtml: string, extra = ""): string {
  return `<span class="mica-table-atomic ${className}" contenteditable="false" data-md="${escapeHtml(token)}"${extra}>${innerHtml}</span>`;
}

/** Render raw inline Markdown of one cell to editable HTML. */
function cellHtml(raw: string, ctx: InlineContext): string {
  const out: string[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  INLINE_PATTERN.lastIndex = 0;
  while ((match = INLINE_PATTERN.exec(raw)) !== null) {
    if (match.index > last) {
      out.push(escapeHtml(unescapeCellText(raw.slice(last, match.index))));
    }
    const token = match[0];
    if (/^<br/i.test(token)) {
      out.push("\n");
    } else if (token.startsWith("![[") || token.startsWith("[[")) {
      const embed = token.startsWith("!");
      const inner = token.replace(/^!?\[\[/, "").replace(/\]\]$/, "");
      const [left, ...rest] = inner.split(/\\?\||\|/);
      const target = (left ?? "").split("#")[0].trim();
      const alias = rest.length ? rest.join("|").trim() : undefined;
      const label = alias || target;
      if (embed && /\.(png|jpe?g|gif|webp|svg|bmp|ico)$/i.test(target)) {
        out.push(
          atomicHtml(
            token,
            "mica-table-img-wrap",
            `<img class="mica-table-img" src="${escapeHtml(imageSrc(target))}" alt="${escapeHtml(label)}" />`,
          ),
        );
      } else {
        const unresolved = ctx.isWikiResolved ? !ctx.isWikiResolved(target) : false;
        out.push(
          atomicHtml(
            token,
            unresolved ? "wikilink unresolved" : "wikilink",
            escapeHtml(label),
            ` data-wiki-target="${escapeHtml(target)}" data-wiki-embed="${embed ? "1" : "0"}"`,
          ),
        );
      }
    } else if (token.startsWith("![")) {
      const image = token.match(/^!\[([^\]]*)\]\(([^)\s]+)\)$/);
      if (image) {
        out.push(
          atomicHtml(
            token,
            "mica-table-img-wrap",
            `<img class="mica-table-img" src="${escapeHtml(imageSrc(image[2]))}" alt="${escapeHtml(image[1])}" />`,
          ),
        );
      } else {
        out.push(escapeHtml(unescapeCellText(token)));
      }
    } else if (token.startsWith("[")) {
      const link = token.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/);
      const href = link ? safeHref(link[2]) : null;
      if (link && href) {
        out.push(
          `<a class="md-link" href="${escapeHtml(href)}" data-md-href="${escapeHtml(link[2])}">${cellHtml(link[1], ctx)}</a>`,
        );
      } else if (link) {
        out.push(atomicHtml(token, "", escapeHtml(link[1])));
      } else {
        out.push(escapeHtml(unescapeCellText(token)));
      }
    } else if (token.startsWith("`")) {
      const code = token.slice(1, -1).replace(/\\\|/g, "|");
      out.push(`<code class="inline-code">${escapeHtml(code)}</code>`);
    } else if (token.startsWith("***")) {
      out.push(`<strong><em>${cellHtml(token.slice(3, -3), ctx)}</em></strong>`);
    } else if (token.startsWith("**")) {
      out.push(`<strong>${cellHtml(token.slice(2, -2), ctx)}</strong>`);
    } else if (token.startsWith("~~")) {
      out.push(`<del>${cellHtml(token.slice(2, -2), ctx)}</del>`);
    } else if (token.startsWith("==")) {
      out.push(`<mark class="inline-mark">${cellHtml(token.slice(2, -2), ctx)}</mark>`);
    } else if (token.startsWith("*")) {
      out.push(`<em>${cellHtml(token.slice(1, -1), ctx)}</em>`);
    } else if (token.startsWith("$")) {
      const source = token.slice(1, -1);
      out.push(
        atomicHtml(
          token,
          "inline-math",
          escapeHtml(formatMath(source) || source),
          ` role="math" aria-label="${escapeHtml(source)}"`,
        ),
      );
    } else if (token.startsWith("#")) {
      const tag = token.slice(1);
      out.push(
        atomicHtml(token, "inline-tag", escapeHtml(token), ` data-tag="${escapeHtml(tag)}"`),
      );
    }
    last = match.index + token.length;
  }
  if (last < raw.length) out.push(escapeHtml(unescapeCellText(raw.slice(last))));
  return out.join("");
}

/** Serialize edited cell DOM back to raw inline Markdown. */
function serializeCellDom(root: HTMLElement): string {
  const walk = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) {
      return escapeCellText(node.textContent ?? "");
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return "";
    const el = node as HTMLElement;
    const atomic = el.dataset.md;
    if (atomic !== undefined) return atomic;
    const tag = el.tagName.toLowerCase();
    if (tag === "br") return "<br>";
    if (tag === "img") {
      const alt = el.getAttribute("alt") ?? "";
      const src = el.getAttribute("src") ?? "";
      return `![${alt}](${src})`;
    }
    let inner = "";
    el.childNodes.forEach((child) => {
      const childTag =
        child.nodeType === Node.ELEMENT_NODE
          ? (child as HTMLElement).tagName.toLowerCase()
          : "";
      if ((childTag === "div" || childTag === "p") && inner && !inner.endsWith("<br>")) {
        inner += "<br>";
      }
      inner += walk(child);
    });
    if (!inner) return "";
    switch (tag) {
      case "strong":
      case "b":
        return `**${inner}**`;
      case "em":
      case "i":
        return `*${inner}*`;
      case "del":
      case "s":
      case "strike":
        return `~~${inner}~~`;
      case "mark":
        return `==${inner}==`;
      case "code": {
        const code = (el.textContent ?? "").replace(/\|/g, "\\|");
        return code.includes("`") ? `\`\`${code}\`\`` : `\`${code}\``;
      }
      case "a": {
        const href = el.dataset.mdHref ?? el.getAttribute("href") ?? "";
        return href ? `[${inner}](${href})` : inner;
      }
      default:
        return inner;
    }
  };
  let out = "";
  root.childNodes.forEach((child) => {
    const childTag =
      child.nodeType === Node.ELEMENT_NODE
        ? (child as HTMLElement).tagName.toLowerCase()
        : "";
    if ((childTag === "div" || childTag === "p") && out && !out.endsWith("<br>")) {
      out += "<br>";
    }
    out += walk(child);
  });
  // A trailing line break typed with Shift+Enter is kept; the canonical
  // form (trimmed by escapeTableCell) decides what lands in the file.
  return out;
}

/** Caret offset in visible-text terms, or -1 when selection is elsewhere. */
function caretTextOffset(root: HTMLElement): { start: number; end: number } | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  const measure = (container: Node, offset: number) => {
    const pre = document.createRange();
    pre.selectNodeContents(root);
    pre.setEnd(container, offset);
    return pre.toString().length;
  };
  return {
    start: measure(range.startContainer, range.startOffset),
    end: measure(range.endContainer, range.endOffset),
  };
}

function setCaretTextOffset(root: HTMLElement, start: number, end = start) {
  const selection = window.getSelection();
  if (!selection) return;
  const locate = (offset: number): { node: Node; at: number } | null => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let remaining = Math.max(0, offset);
    let node = walker.nextNode();
    let last: Node | null = null;
    while (node) {
      const length = node.textContent?.length ?? 0;
      if (remaining <= length) return { node, at: remaining };
      remaining -= length;
      last = node;
      node = walker.nextNode();
    }
    return last ? { node: last, at: last.textContent?.length ?? 0 } : null;
  };
  const from = locate(start);
  const to = locate(end);
  const range = document.createRange();
  if (from && to) {
    range.setStart(from.node, from.at);
    range.setEnd(to.node, to.at);
  } else {
    range.selectNodeContents(root);
    range.collapse(false);
  }
  selection.removeAllRanges();
  selection.addRange(range);
}

function insertTextAtCaret(root: HTMLElement, text: string) {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer)) return;
  range.deleteContents();
  const node = document.createTextNode(text);
  range.insertNode(node);
  range.setStartAfter(node);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

/* ------------------------------------------------------------------ */
/* One editable cell (uncontrolled contentEditable)                    */
/* ------------------------------------------------------------------ */

type CellEditorProps = {
  /** Raw inline Markdown of this cell. */
  value: string;
  row: number;
  col: number;
  lang: Lang;
  readOnly: boolean;
  spellCheck: boolean;
  ctx: InlineContext;
  registerRef: (pos: CellPos, el: HTMLElement | null) => void;
  /** Returns the canonical cell value that will land in the file. */
  onInput: (pos: CellPos, markdown: string) => string;
  onFocusCell: (pos: CellPos) => void;
  onBlurCell: (pos: CellPos, event: React.FocusEvent) => void;
  onKeyDownCell: (pos: CellPos, event: ReactKeyboardEvent<HTMLElement>) => void;
  onContextMenuCell: (pos: CellPos, event: ReactMouseEvent) => void;
  onPointerDownCell: (pos: CellPos, event: ReactPointerEvent) => void;
  onNavigateToken: (target: HTMLElement, event: ReactMouseEvent) => void;
};

function CellEditor(props: CellEditorProps) {
  const { value, row, col, lang, readOnly, spellCheck, ctx } = props;
  const ref = useRef<HTMLDivElement | null>(null);
  // Last raw value this DOM reflects (rendered or emitted). Incoming
  // values equal to it must not rewrite the DOM (caret / IME safety);
  // different values are external changes (undo, row/column ops).
  const reflectedRef = useRef<string | null>(null);
  const composingRef = useRef(false);
  const posRef = useRef<CellPos>({ row, col });
  posRef.current = { row, col };

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || reflectedRef.current === value) return;
    const focused = document.activeElement === el;
    const caret = focused ? caretTextOffset(el) : null;
    el.innerHTML = cellHtml(value, ctx);
    reflectedRef.current = value;
    if (focused && caret) setCaretTextOffset(el, caret.start, caret.end);
    // ctx identity changes every render; value is the real trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const emit = () => {
    const el = ref.current;
    if (!el || composingRef.current) return;
    const markdown = serializeCellDom(el);
    reflectedRef.current = props.onInput(posRef.current, markdown);
  };

  return (
    <div
      ref={(el) => {
        ref.current = el;
        props.registerRef(posRef.current, el);
      }}
      className="mica-table-cell"
      data-mica-cell=""
      data-row={row}
      data-col={col}
      role="textbox"
      aria-multiline="true"
      aria-label={
        row === 0
          ? tr(lang, `表头第 ${col + 1} 列`, `Header column ${col + 1}`)
          : tr(lang, `第 ${row + 1} 行第 ${col + 1} 列`, `Row ${row + 1}, column ${col + 1}`)
      }
      contentEditable={!readOnly}
      suppressContentEditableWarning
      spellCheck={spellCheck}
      onInput={emit}
      onCompositionStart={() => {
        composingRef.current = true;
      }}
      onCompositionEnd={() => {
        composingRef.current = false;
        emit();
      }}
      onFocus={() => props.onFocusCell(posRef.current)}
      onBlur={(event) => {
        // Normalize typed markers (**x**, \|) to their rendered form.
        const el = ref.current;
        if (el && reflectedRef.current !== null) {
          el.innerHTML = cellHtml(reflectedRef.current, ctx);
        }
        props.onBlurCell(posRef.current, event);
      }}
      onKeyDown={(event) => props.onKeyDownCell(posRef.current, event)}
      onContextMenu={(event) => props.onContextMenuCell(posRef.current, event)}
      onPointerDown={(event) => props.onPointerDownCell(posRef.current, event)}
      onClick={(event) => {
        const target = event.target as HTMLElement;
        if (target.closest("a")) event.preventDefault();
        props.onNavigateToken(target, event);
      }}
      onPaste={(event) => {
        if (readOnly) return;
        event.preventDefault();
        const text = event.clipboardData
          .getData("text/plain")
          .replace(/\r\n/g, "\n")
          .replace(/\t/g, " ");
        const el = ref.current;
        if (el && text) {
          insertTextAtCaret(el, text);
          emit();
        }
      }}
    />
  );
}

/* ------------------------------------------------------------------ */
/* Table block editor                                                  */
/* ------------------------------------------------------------------ */

export function TableBlockEditor(props: TableBlockEditorProps) {
  const {
    source,
    lang,
    readOnly = false,
    spellCheck = false,
    onChangeSource,
    onEditSessionStart,
    onEditSessionEnd,
    onRequestSourceEdit,
    onRequestBlockMenu,
    onWiki,
    onTag,
    isWikiResolved,
  } = props;

  const model = useMemo(() => parseTable(source), [source]);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const cellRefs = useRef(new Map<string, HTMLElement>());
  const pendingFocusRef = useRef<(CellPos & { select?: boolean }) | null>(null);
  const suppressHandleClickRef = useRef(false);
  const longPressRef = useRef<{ timer: number; x: number; y: number } | null>(null);
  const [hover, setHover] = useState<CellPos | null>(null);
  const [focused, setFocused] = useState<CellPos | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);

  const ctx = useMemo<InlineContext>(() => ({ isWikiResolved }), [isWikiResolved]);

  const registerRef = (pos: CellPos, el: HTMLElement | null) => {
    const key = `${pos.row}:${pos.col}`;
    if (el) cellRefs.current.set(key, el);
    else cellRefs.current.delete(key);
  };

  const focusCell = (pos: CellPos, select = false) => {
    const el = cellRefs.current.get(`${pos.row}:${pos.col}`);
    if (!el) return;
    el.focus();
    if (select) {
      const selection = window.getSelection();
      if (selection) {
        const range = document.createRange();
        range.selectNodeContents(el);
        selection.removeAllRanges();
        selection.addRange(range);
      }
    } else {
      setCaretTextOffset(el, (el.textContent ?? "").length);
    }
  };

  // Apply a focus request queued by a structural operation, once the
  // new model has rendered.
  useLayoutEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    pendingFocusRef.current = null;
    focusCell(pending, pending.select);
  });

  if (!model) {
    // Host mounted us for a table block whose source no longer parses
    // as one (e.g. mid source-edit); show the raw source untouched.
    return (
      <div className="tbl-wrap mica-table" data-block-kind="table">
        <pre className="mica-table-fallback">{source}</pre>
      </div>
    );
  }

  const rowCount = model.rows.length;
  const colCount = tableColumnCount(model);

  /** Discrete structural change: one undo step, optional focus target. */
  const applyModel = (next: TableModel, focus?: CellPos & { select?: boolean }) => {
    const nextSource = serializeTable(next);
    if (next === model || nextSource === source) {
      if (focus) focusCell(focus, focus.select);
      return;
    }
    if (focus) pendingFocusRef.current = focus;
    onChangeSource(nextSource, { discrete: true });
  };

  const handleCellInput = (pos: CellPos, markdown: string): string => {
    const canonical = escapeTableCell(markdown);
    onChangeSource(serializeTable(setTableCell(model, pos.row, pos.col, canonical)), {
      discrete: false,
    });
    return canonical;
  };

  const moveFocus = (pos: CellPos, select = true) => {
    focusCell(pos, select);
  };

  const handleKeyDownCell = (pos: CellPos, event: ReactKeyboardEvent<HTMLElement>) => {
    if (readOnly || event.nativeEvent.isComposing) return;
    const el = event.currentTarget;
    const mod = event.metaKey || event.ctrlKey;
    if (event.key === "Tab") {
      const flat = pos.row * colCount + pos.col;
      if (event.shiftKey) {
        if (flat === 0) return; // let focus leave the table backwards
        event.preventDefault();
        const prev = flat - 1;
        moveFocus({ row: Math.floor(prev / colCount), col: prev % colCount });
      } else {
        event.preventDefault();
        if (flat === rowCount * colCount - 1) {
          // Tab in the last cell appends a row and lands in its first cell.
          applyModel(appendTableRow(model), { row: rowCount, col: 0, select: true });
        } else {
          const next = flat + 1;
          moveFocus({ row: Math.floor(next / colCount), col: next % colCount });
        }
      }
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (event.shiftKey) {
        // In-cell line break, stored as <br> in the Markdown source.
        insertTextAtCaret(el, "\n");
        el.dispatchEvent(new InputEvent("input", { bubbles: true }));
      } else if (pos.row < rowCount - 1) {
        moveFocus({ row: pos.row + 1, col: pos.col });
      } else {
        applyModel(appendTableRow(model), { row: rowCount, col: pos.col, select: true });
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      el.blur();
      return;
    }
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault();
      const rect = el.getBoundingClientRect();
      setMenu({ kind: "cell", ...pos, x: rect.left, y: rect.bottom });
      return;
    }
    if (mod && !event.altKey) {
      const key = event.key.toLowerCase();
      const command =
        key === "b" ? "bold" : key === "i" ? "italic" : event.shiftKey && key === "x" ? "strikeThrough" : null;
      if (command) {
        event.preventDefault();
        document.execCommand(command);
        el.dispatchEvent(new InputEvent("input", { bubbles: true }));
      }
      return;
    }
    // Arrow navigation between cells at text edges (single-line cells
    // for Up/Down so multi-line <br> cells keep caret movement).
    const caret = caretTextOffset(el);
    if (!caret || caret.start !== caret.end) return;
    const textLength = (el.textContent ?? "").length;
    const singleLine = !(el.textContent ?? "").includes("\n");
    if (event.key === "ArrowUp" && singleLine && pos.row > 0) {
      event.preventDefault();
      moveFocus({ row: pos.row - 1, col: pos.col }, false);
    } else if (event.key === "ArrowDown" && singleLine && pos.row < rowCount - 1) {
      event.preventDefault();
      moveFocus({ row: pos.row + 1, col: pos.col }, false);
    } else if (event.key === "ArrowLeft" && caret.start === 0) {
      const flat = pos.row * colCount + pos.col;
      if (flat > 0) {
        event.preventDefault();
        const prev = flat - 1;
        moveFocus({ row: Math.floor(prev / colCount), col: prev % colCount }, false);
      }
    } else if (event.key === "ArrowRight" && caret.start === textLength) {
      const flat = pos.row * colCount + pos.col;
      if (flat < rowCount * colCount - 1) {
        event.preventDefault();
        const next = flat + 1;
        moveFocus({ row: Math.floor(next / colCount), col: next % colCount }, false);
      }
    }
  };

  const openMenu = (kind: MenuKind, pos: CellPos, x: number, y: number) => {
    if (readOnly) return;
    setMenu({ kind, ...pos, x, y });
  };

  const handleContextMenuCell = (pos: CellPos, event: ReactMouseEvent) => {
    if (readOnly) return;
    // Table cells hijack right-click (Notion does the same); the generic
    // block menu stays reachable from inside this menu.
    event.preventDefault();
    event.stopPropagation();
    openMenu("cell", pos, event.clientX, event.clientY);
  };

  const clearLongPress = () => {
    if (longPressRef.current) {
      window.clearTimeout(longPressRef.current.timer);
      longPressRef.current = null;
    }
  };

  const handlePointerDownCell = (pos: CellPos, event: ReactPointerEvent) => {
    if (readOnly || event.pointerType !== "touch") return;
    clearLongPress();
    const { clientX: x, clientY: y } = event;
    const timer = window.setTimeout(() => {
      longPressRef.current = null;
      if (navigator.vibrate) navigator.vibrate(10);
      openMenu("cell", pos, x, y);
    }, 550);
    longPressRef.current = { timer, x, y };
    const cancel = (move: PointerEvent) => {
      if (Math.hypot(move.clientX - x, move.clientY - y) > 10) clearLongPress();
    };
    const done = () => {
      clearLongPress();
      window.removeEventListener("pointermove", cancel);
      window.removeEventListener("pointerup", done);
      window.removeEventListener("pointercancel", done);
    };
    window.addEventListener("pointermove", cancel);
    window.addEventListener("pointerup", done);
    window.addEventListener("pointercancel", done);
  };

  const handleNavigateToken = (target: HTMLElement, event: ReactMouseEvent) => {
    // Plain click edits; Cmd/Ctrl+click follows wikilinks / tags / links.
    if (!event.metaKey && !event.ctrlKey) return;
    const wiki = target.closest<HTMLElement>("[data-wiki-target]");
    if (wiki?.dataset.wikiTarget) {
      onWiki?.(wiki.dataset.wikiTarget, wiki.dataset.wikiEmbed === "1");
      return;
    }
    const tag = target.closest<HTMLElement>("[data-tag]");
    if (tag?.dataset.tag) {
      onTag?.(tag.dataset.tag);
      return;
    }
    const link = target.closest<HTMLAnchorElement>("a[data-md-href]");
    if (link) window.open(link.href, "_blank", "noopener,noreferrer");
  };

  /* ---------------- Drag reorder (row / column handles) ---------------- */

  const startHandleDrag = (
    kind: "row" | "column",
    index: number,
    origin: CellPos,
    event: ReactPointerEvent<HTMLButtonElement>,
  ) => {
    if (readOnly || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const handleEl = event.currentTarget;
    const startX = event.clientX;
    const startY = event.clientY;
    let moved = false;
    let target = index;

    const computeTarget = (clientX: number, clientY: number): DragState => {
      const body = bodyRef.current;
      const root = rootRef.current;
      if (!body || !root) return { kind, from: index, to: index, line: null };
      const bodyRect = body.getBoundingClientRect();
      if (kind === "row") {
        const rows = Array.from(root.querySelectorAll<HTMLElement>("[data-table-row]"));
        let to = rows.length - 1;
        for (let i = 0; i < rows.length; i += 1) {
          const rect = rows[i].getBoundingClientRect();
          if (clientY < rect.top + rect.height / 2) {
            to = i;
            break;
          }
        }
        const rect = rows[to]?.getBoundingClientRect();
        const line =
          rect && to !== index
            ? {
                left: 0,
                top: (to < index ? rect.top : rect.bottom) - bodyRect.top - 1,
                width: bodyRect.width,
                height: 2,
              }
            : null;
        return { kind, from: index, to, line };
      }
      const cols = Array.from(root.querySelectorAll<HTMLElement>("[data-table-col]"));
      let to = cols.length - 1;
      for (let i = 0; i < cols.length; i += 1) {
        const rect = cols[i].getBoundingClientRect();
        if (clientX < rect.left + rect.width / 2) {
          to = i;
          break;
        }
      }
      const rect = cols[to]?.getBoundingClientRect();
      const line =
        rect && to !== index
          ? {
              left: (to < index ? rect.left : rect.right) - bodyRect.left - 1,
              top: 0,
              width: 2,
              height: bodyRect.height,
            }
          : null;
      return { kind, from: index, to, line };
    };

    const onMove = (move: PointerEvent) => {
      if (!moved && Math.hypot(move.clientX - startX, move.clientY - startY) < 4) return;
      moved = true;
      const next = computeTarget(move.clientX, move.clientY);
      target = next.to;
      setDrag(next);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      setDrag(null);
      suppressHandleClickRef.current = true;
      if (moved) {
        if (target !== index) {
          if (kind === "row") {
            applyModel(moveTableRow(model, index, target), { row: target, col: origin.col });
          } else {
            applyModel(moveTableColumn(model, index, target), { row: origin.row, col: target });
          }
        }
      } else {
        // Plain click on a handle opens its menu.
        const rect = handleEl.getBoundingClientRect();
        openMenu(kind, origin, rect.left, rect.bottom + 4);
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const handleHandleClick = (
    kind: "row" | "column",
    origin: CellPos,
    event: ReactMouseEvent<HTMLButtonElement>,
  ) => {
    // Pointer clicks are handled in pointerup (click vs drag); only
    // keyboard activation (detail 0) reaches the menu from here.
    if (suppressHandleClickRef.current) {
      suppressHandleClickRef.current = false;
      return;
    }
    if (event.detail !== 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    openMenu(kind, origin, rect.left, rect.bottom + 4);
  };

  /* ---------------- Menu actions ---------------- */

  const menuFocus = (pos: CellPos) => ({ ...pos, select: false });

  const rowMenuItems = (row: number, col: number) => (
    <>
      <DropdownMenuItem
        className="mica-table-menu-item"
        onSelect={() => applyModel(insertTableRow(model, row), menuFocus({ row, col }))}
      >
        <ArrowUp /> {tr(lang, "在上方插入行", "Insert row above")}
      </DropdownMenuItem>
      <DropdownMenuItem
        className="mica-table-menu-item"
        onSelect={() => applyModel(insertTableRow(model, row + 1), menuFocus({ row: row + 1, col }))}
      >
        <ArrowDown /> {tr(lang, "在下方插入行", "Insert row below")}
      </DropdownMenuItem>
      <DropdownMenuItem
        className="mica-table-menu-item"
        onSelect={() => applyModel(duplicateTableRow(model, row), menuFocus({ row: row + 1, col }))}
      >
        <Copy /> {tr(lang, "复制行", "Duplicate row")}
      </DropdownMenuItem>
      <DropdownMenuItem
        className="mica-table-menu-item"
        onSelect={() => applyModel(clearTableRow(model, row), menuFocus({ row, col }))}
      >
        <Eraser /> {tr(lang, "清空行", "Clear row")}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        className="mica-table-menu-item"
        variant="destructive"
        disabled={rowCount <= 1}
        onSelect={() =>
          applyModel(deleteTableRow(model, row), menuFocus({ row: Math.min(row, rowCount - 2), col }))
        }
      >
        <Trash2 /> {tr(lang, "删除行", "Delete row")}
      </DropdownMenuItem>
    </>
  );

  const alignItems = (col: number, row: number) => {
    const aligns: { value: TableAlign; zh: string; en: string; Icon: typeof AlignLeft }[] = [
      { value: "left", zh: "左对齐", en: "Align left", Icon: AlignLeft },
      { value: "center", zh: "居中对齐", en: "Align center", Icon: AlignCenter },
      { value: "right", zh: "右对齐", en: "Align right", Icon: AlignRight },
    ];
    return aligns.map(({ value, zh, en, Icon }) => (
      <DropdownMenuItem
        key={value}
        className="mica-table-menu-item"
        onSelect={() => applyModel(setTableColumnAlign(model, col, value), menuFocus({ row, col }))}
      >
        <Icon /> {tr(lang, zh, en)}
        {model.aligns[col] === value && <Check className="mica-table-menu-check" />}
      </DropdownMenuItem>
    ));
  };

  const columnMenuItems = (col: number, row: number, withAlign = true) => (
    <>
      <DropdownMenuItem
        className="mica-table-menu-item"
        onSelect={() => applyModel(insertTableColumn(model, col), menuFocus({ row, col }))}
      >
        <ArrowLeft /> {tr(lang, "在左侧插入列", "Insert column left")}
      </DropdownMenuItem>
      <DropdownMenuItem
        className="mica-table-menu-item"
        onSelect={() => applyModel(insertTableColumn(model, col + 1), menuFocus({ row, col: col + 1 }))}
      >
        <ArrowRight /> {tr(lang, "在右侧插入列", "Insert column right")}
      </DropdownMenuItem>
      <DropdownMenuItem
        className="mica-table-menu-item"
        onSelect={() => applyModel(duplicateTableColumn(model, col), menuFocus({ row, col: col + 1 }))}
      >
        <Copy /> {tr(lang, "复制列", "Duplicate column")}
      </DropdownMenuItem>
      <DropdownMenuItem
        className="mica-table-menu-item"
        onSelect={() => applyModel(clearTableColumn(model, col), menuFocus({ row, col }))}
      >
        <Eraser /> {tr(lang, "清空列", "Clear column")}
      </DropdownMenuItem>
      {withAlign && (
        <>
          <DropdownMenuSeparator />
          {alignItems(col, row)}
        </>
      )}
      <DropdownMenuSeparator />
      <DropdownMenuItem
        className="mica-table-menu-item"
        variant="destructive"
        disabled={colCount <= 1}
        onSelect={() =>
          applyModel(deleteTableColumn(model, col), menuFocus({ row, col: Math.min(col, colCount - 2) }))
        }
      >
        <Trash2 /> {tr(lang, "删除列", "Delete column")}
      </DropdownMenuItem>
    </>
  );

  const renderMenu = () => {
    if (!menu) return null;
    return (
      <DropdownMenu
        open
        onOpenChange={(open) => {
          if (open) return;
          const origin = { row: menu.row, col: menu.col };
          setMenu(null);
          // Esc / click-away returns focus to the origin cell, unless a
          // menu action already queued a focus target or the user
          // clicked into another cell.
          window.requestAnimationFrame(() => {
            if (pendingFocusRef.current) return;
            const active = document.activeElement;
            if (!active || active === document.body) focusCell(origin);
          });
        }}
      >
        <DropdownMenuTrigger asChild>
          <span
            aria-hidden="true"
            tabIndex={-1}
            className="mica-table-menu-anchor"
            style={{ left: menu.x, top: menu.y }}
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          side="bottom"
          align="start"
          sideOffset={2}
          collisionPadding={8}
          className="dropdown mica-table-menu"
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          {menu.kind === "row" && rowMenuItems(menu.row, menu.col)}
          {menu.kind === "column" && columnMenuItems(menu.col, menu.row)}
          {menu.kind === "cell" && (
            <>
              <DropdownMenuItem
                className="mica-table-menu-item"
                onSelect={() =>
                  applyModel(
                    setTableCell(model, menu.row, menu.col, ""),
                    menuFocus({ row: menu.row, col: menu.col }),
                  )
                }
              >
                <Eraser /> {tr(lang, "清空单元格", "Clear cell")}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="mica-table-menu-label">
                {tr(lang, "行", "Row")}
              </DropdownMenuLabel>
              {rowMenuItems(menu.row, menu.col)}
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="mica-table-menu-label">
                {tr(lang, "列", "Column")}
              </DropdownMenuLabel>
              {columnMenuItems(menu.col, menu.row, false)}
              <DropdownMenuSeparator />
              {alignItems(menu.col, menu.row)}
              {(onRequestSourceEdit || onRequestBlockMenu) && <DropdownMenuSeparator />}
              {onRequestSourceEdit && (
                <DropdownMenuItem
                  className="mica-table-menu-item"
                  onSelect={() => onRequestSourceEdit()}
                >
                  <FileCode2 /> {tr(lang, "源码编辑", "Edit source")}
                </DropdownMenuItem>
              )}
              {onRequestBlockMenu && (
                <DropdownMenuItem
                  className="mica-table-menu-item"
                  onSelect={() => onRequestBlockMenu({ x: menu.x, y: menu.y })}
                >
                  <LayoutGrid /> {tr(lang, "块菜单", "Block menu")}
                </DropdownMenuItem>
              )}
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  };

  /* ---------------- Render ---------------- */

  const activeRow = drag?.kind === "row" ? drag.from : menu?.row ?? focused?.row ?? hover?.row;
  const activeCol = drag?.kind === "column" ? drag.from : menu?.col ?? focused?.col ?? hover?.col;

  const renderCell = (row: number, col: number) => {
    const isHeader = row === 0;
    const Tag = isHeader ? "th" : "td";
    return (
      <Tag
        key={col}
        {...(isHeader ? { "data-table-col": col } : {})}
        className={cn(
          drag?.kind === "column" && drag.from === col && "mica-table-dragging-col",
          menu?.kind === "column" && menu.col === col && "mica-table-menu-col",
        )}
        style={{ textAlign: model.aligns[col] }}
        onMouseEnter={() => setHover({ row, col })}
      >
        {!readOnly && col === 0 && (
          <button
            type="button"
            tabIndex={-1}
            className={cn("mica-table-handle mica-table-row-handle", activeRow === row && "visible")}
            aria-label={tr(lang, `第 ${row + 1} 行菜单，拖拽重排`, `Row ${row + 1} menu, drag to reorder`)}
            title={tr(lang, "行菜单 / 拖拽重排", "Row menu / drag to reorder")}
            onPointerDown={(event) => startHandleDrag("row", row, { row, col }, event)}
            onClick={(event) => handleHandleClick("row", { row, col }, event)}
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
              openMenu("row", { row, col }, event.clientX, event.clientY);
            }}
          >
            <GripVertical className="size-3" />
          </button>
        )}
        {!readOnly && isHeader && (
          <button
            type="button"
            tabIndex={-1}
            className={cn("mica-table-handle mica-table-col-handle", activeCol === col && "visible")}
            aria-label={tr(lang, `第 ${col + 1} 列菜单，拖拽重排`, `Column ${col + 1} menu, drag to reorder`)}
            title={tr(lang, "列菜单 / 拖拽重排", "Column menu / drag to reorder")}
            onPointerDown={(event) => startHandleDrag("column", col, { row, col }, event)}
            onClick={(event) => handleHandleClick("column", { row, col }, event)}
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
              openMenu("column", { row, col }, event.clientX, event.clientY);
            }}
          >
            <GripHorizontal className="size-3" />
          </button>
        )}
        <CellEditor
          value={model.rows[row][col]}
          row={row}
          col={col}
          lang={lang}
          readOnly={readOnly}
          spellCheck={spellCheck}
          ctx={ctx}
          registerRef={registerRef}
          onInput={handleCellInput}
          onFocusCell={(pos) => {
            setFocused(pos);
            onEditSessionStart?.();
          }}
          onBlurCell={(_pos, event) => {
            setFocused((current) =>
              current && current.row === _pos.row && current.col === _pos.col ? null : current,
            );
            const next = event.relatedTarget as Node | null;
            if (!next || !rootRef.current?.contains(next)) onEditSessionEnd?.();
          }}
          onKeyDownCell={handleKeyDownCell}
          onContextMenuCell={handleContextMenuCell}
          onPointerDownCell={handlePointerDownCell}
          onNavigateToken={handleNavigateToken}
        />
      </Tag>
    );
  };

  return (
    <div
      ref={rootRef}
      className="tbl-wrap mica-table"
      data-block-kind="table"
      onMouseLeave={() => setHover(null)}
    >
      <div className="tbl-head">
        <Table2 className="size-4" />
        <span>{tr(lang, "表格", "Table")}</span>
        <span className="tbl-head-sp" />
        <Badge variant="secondary" className="badge">
          {tr(lang, "Markdown 表格", "Markdown table")}
        </Badge>
        {!readOnly && onRequestSourceEdit && (
          <button
            type="button"
            className="mica-table-src-btn"
            title={tr(lang, "源码编辑", "Edit source")}
            aria-label={tr(lang, "源码编辑", "Edit source")}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onRequestSourceEdit()}
          >
            <FileCode2 className="size-3.5" />
          </button>
        )}
      </div>
      <div ref={bodyRef} className="mica-table-body">
        <div className="tbl-scroll">
          <table className="md-table mica-table-grid">
            <thead>
              <tr
                data-table-row={0}
                className={cn(
                  drag?.kind === "row" && drag.from === 0 && "mica-table-dragging-row",
                  menu?.kind === "row" && menu.row === 0 && "mica-table-menu-row",
                )}
              >
                {model.rows[0].map((_, col) => renderCell(0, col))}
              </tr>
            </thead>
            <tbody>
              {model.rows.slice(1).map((cells, index) => {
                const row = index + 1;
                return (
                  <tr
                    key={row}
                    data-table-row={row}
                    className={cn(
                      drag?.kind === "row" && drag.from === row && "mica-table-dragging-row",
                      menu?.kind === "row" && menu.row === row && "mica-table-menu-row",
                    )}
                  >
                    {cells.map((_, col) => renderCell(row, col))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {!readOnly && (
          <>
            <button
              type="button"
              tabIndex={-1}
              className="mica-table-add mica-table-add-col"
              aria-label={tr(lang, "添加列", "Add column")}
              title={tr(lang, "添加列", "Add column")}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() =>
                applyModel(appendTableColumn(model), { row: 0, col: colCount, select: true })
              }
            >
              <Plus className="size-3.5" />
            </button>
            <button
              type="button"
              tabIndex={-1}
              className="mica-table-add mica-table-add-row"
              aria-label={tr(lang, "添加行", "Add row")}
              title={tr(lang, "添加行", "Add row")}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() =>
                applyModel(appendTableRow(model), { row: rowCount, col: 0, select: true })
              }
            >
              <Plus className="size-3.5" />
            </button>
          </>
        )}
        {drag?.line && (
          <div
            className="mica-table-drop-line"
            aria-hidden="true"
            style={{
              left: drag.line.left,
              top: drag.line.top,
              width: drag.line.width,
              height: drag.line.height,
            }}
          />
        )}
      </div>
      {renderMenu()}
    </div>
  );
}
