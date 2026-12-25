import { useEffect, useRef, useState } from "react";
import type { Lang } from "@/lib/i18n";
import { tr } from "@/lib/i18n";
import type { Prefs } from "@/lib/prefs";
import { cn } from "@/lib/utils";
import { indentLevel, parsePastedText } from "@/lib/blocks";
import {
  addListItemAfter,
  deleteListItem,
  foldKey,
  foldOccurrences,
  listHasChildren,
  moveListItem,
  renumberOrdered,
} from "@/lib/blockOps";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Plus, Trash2 } from "lucide-react";
import { Checkbox } from "./ui/checkbox";

type SimpleKind = "paragraph" | "heading" | "quote" | "list" | "todo";

export type SimpleFocus = { line?: number; offset?: number; endOffset?: number };

type CompletionInfo = {
  query: string;
  start: number;
  end: number;
  tagMode: boolean;
  embed: boolean;
  line?: number;
};

type Props = {
  block: string;
  kind: SimpleKind;
  lang: Lang;
  prefs: Prefs;
  initialFocus?: SimpleFocus | null;
  canMergePrev: boolean;
  onChangeSource: (source: string) => void;
  onReplace: (
    sources: string[],
    focus?: { blockOffset?: number; line?: number; offset?: number },
  ) => void;
  onMergePrev: (text: string) => void;
  onSlashQuery: (query: string, element: HTMLElement) => void;
  onSlashClose: () => void;
  onSlashKey: (event: React.KeyboardEvent) => boolean;
  onCompletion: (info: CompletionInfo, element: HTMLElement) => void;
  onCompletionClose: () => void;
  onDone: () => void;
  /** Esc: leave editing into block-selection mode (vs blur). */
  onEscape?: () => void;
  onConvertStructural: (source: string, selection?: { start: number; end: number }) => void;
  onDeleteEmpty: () => void;
  insertRequest?: { text: string; start: number; end: number; line?: number; seq: number; selectStart?: number; selectEnd?: number } | null;
  /** Fold view state (§7), owned by the editor and persisted per note. */
  notePath?: string;
  folded?: Set<string>;
  onToggleFold?: (key: string) => void;
};

type ListLine = { prefix: string; text: string };

function plainText(block: string, kind: SimpleKind): string {
  if (kind === "heading") {
    const lines = block.split("\n");
    return [lines[0]?.replace(/^#{1,6}\s+/, "") ?? "", ...lines.slice(1)].join("\n");
  }
  if (kind === "quote") {
    return block
      .split("\n")
      .map((line) => line.replace(/^\s*>\s?/, ""))
      .join("\n");
  }
  return block;
}

function headingPrefix(block: string): string {
  const match = block.match(/^(#{1,6}\s+)/);
  return match ? match[1] : "# ";
}

function sourceFromText(text: string, kind: SimpleKind, prefix: string): string {
  if (kind === "heading") return `${prefix}${text}`;
  if (kind === "quote") {
    return text
      .split("\n")
      .map((line) => `> ${line}`)
      .join("\n");
  }
  return text;
}

function parseListLines(block: string, kind: "list" | "todo"): ListLine[] {
  const lines = block.split("\n");
  const parsed: ListLine[] = [];
  for (const line of lines) {
    if (kind === "todo") {
      const match = line.match(/^(\s*[-*+]\s+\[[ xX]\]\s?)(.*)$/);
      if (match) {
        parsed.push({ prefix: match[1], text: match[2] });
        continue;
      }
    }
    const match = line.match(/^(\s*(?:[-*+]|\d+\.)\s+)(.*)$/);
    if (match) parsed.push({ prefix: match[1], text: match[2] });
    else parsed.push({ prefix: kind === "todo" ? "- [ ] " : "- ", text: line });
  }
  return parsed.length ? parsed : [{ prefix: kind === "todo" ? "- [ ] " : "- ", text: "" }];
}

function serializeListLines(lines: ListLine[]): string {
  return lines.map((line) => `${line.prefix}${line.text}`).join("\n");
}

function nextListPrefix(previous: string, kind: "list" | "todo"): string {
  if (kind === "todo") {
    const match = previous.match(/^(\s*[-*+]\s+)\[[ xX]\](\s?)$/);
    if (match) return `${match[1]}[ ]${match[2] || " "}`;
    return "- [ ] ";
  }
  const ordered = previous.match(/^(\s*)(\d+)\.(\s+)$/);
  if (ordered) return `${ordered[1]}${Number(ordered[2]) + 1}.${ordered[3]}`;
  const indent = previous.match(/^(\s*)/)?.[1] ?? "";
  return `${indent}- `;
}

function isTodoPrefix(prefix: string): boolean {
  return /^\s*[-*+]\s+\[[ xX]\]\s?$/.test(prefix);
}

function todoChecked(prefix: string): boolean {
  return /\[[xX]\]/.test(prefix);
}

function toggleTodoPrefix(prefix: string): string {
  return todoChecked(prefix) ? prefix.replace(/\[[xX]\]/, "[ ]") : prefix.replace(/\[ \]/, "[x]");
}

function markerLabel(prefix: string, kind: "list" | "todo"): string {
  if (kind === "todo") return "";
  const ordered = prefix.match(/^\s*(\d+)\./);
  if (ordered) return `${ordered[1]}.`;
  const level = indentLevel(prefix);
  if (level === 1) return "◦";
  if (level >= 2) return "▪";
  return "•";
}

function setPrefixLevel(prefix: string, level: number): string {
  return `${"  ".repeat(level)}${prefix.replace(/^[ \t]*/, "")}`;
}

function caretOffset(root: HTMLElement): number {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return (root.textContent ?? "").length;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer)) return (root.textContent ?? "").length;
  const pre = range.cloneRange();
  pre.selectNodeContents(root);
  pre.setEnd(range.startContainer, range.startOffset);
  return pre.toString().length;
}

function selectionOffsets(root: HTMLElement): { start: number; end: number } {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) {
    const length = (root.textContent ?? "").length;
    return { start: length, end: length };
  }
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) {
    const length = (root.textContent ?? "").length;
    return { start: length, end: length };
  }
  const startRange = document.createRange();
  startRange.selectNodeContents(root);
  startRange.setEnd(range.startContainer, range.startOffset);
  const endRange = document.createRange();
  endRange.selectNodeContents(root);
  endRange.setEnd(range.endContainer, range.endOffset);
  const start = startRange.toString().length;
  const end = endRange.toString().length;
  return start <= end ? { start, end } : { start: end, end: start };
}

function setCaret(root: HTMLElement, offset: number, endOffset?: number) {
  if (endOffset !== undefined && endOffset !== offset) {
    const selection = window.getSelection();
    if (!selection) return;
    const range = document.createRange();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let remainingStart = Math.max(0, offset);
    let remainingEnd = Math.max(0, endOffset);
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
    } else {
      range.selectNodeContents(root);
    }
    selection.removeAllRanges();
    selection.addRange(range);
    return;
  }
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let remaining = Math.max(0, offset);
  let node = walker.nextNode();
  let last: Node | null = null;
  while (node) {
    const length = node.textContent?.length ?? 0;
    if (remaining <= length) {
      range.setStart(node, remaining);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
      return;
    }
    remaining -= length;
    last = node;
    node = walker.nextNode();
  }
  if (last) {
    range.setStart(last, last.textContent?.length ?? 0);
  } else {
    range.selectNodeContents(root);
    range.collapse(false);
  }
  selection.removeAllRanges();
  selection.addRange(range);
}

function normalizeEditableText(raw: string): string {
  return raw.replace(/\u00a0/g, " ").replace(/\n$/, "");
}

function slashQueryOf(text: string): string | null {
  return /^\/[^\s/]*$/.test(text) ? text.slice(1) : null;
}

function placeholderFor(kind: SimpleKind, heading: string, lang: Lang): string {
  if (kind === "heading") {
    const level = Math.min(6, Math.max(1, heading.trim().length));
    return tr(lang, `标题 ${level}`, `Heading ${level}`);
  }
  if (kind === "quote") return tr(lang, "引用", "Quote");
  if (kind === "list") return tr(lang, "列表项", "List item");
  if (kind === "todo") return tr(lang, "待办事项", "To-do");
  return tr(lang, "输入 / 唤起菜单，或直接开始写…", "Type '/' for commands");
}

function completionFromText(
  text: string,
  cursor: number,
  prefs: Prefs,
): CompletionInfo | null {
  if (!prefs.wikiComplete) return null;
  const before = text.slice(0, cursor);
  const wiki = before.match(/(!?)\[\[([^\]\n]*)$/);
  if (wiki) {
    return {
      query: wiki[2],
      start: cursor - wiki[0].length,
      end: cursor,
      tagMode: false,
      embed: wiki[1] === "!",
    };
  }
  const tag = before.match(/(?:^|\s)#([^\s#]*)$/);
  if (tag) {
    const query = tag[1];
    return {
      query,
      start: cursor - query.length - 1,
      end: cursor,
      tagMode: true,
      embed: false,
    };
  }
  return null;
}

export function SimpleBlockEditor({
  block,
  kind,
  lang,
  prefs,
  initialFocus,
  canMergePrev,
  onChangeSource,
  onReplace,
  onMergePrev,
  onSlashQuery,
  onSlashClose,
  onSlashKey,
  onCompletion,
  onCompletionClose,
  onDone,
  onEscape,
  onConvertStructural,
  onDeleteEmpty,
  insertRequest,
  folded,
  onToggleFold,
}: Props) {
  const isList = kind === "list" || kind === "todo";
  const heading = kind === "heading" ? headingPrefix(block) : "# ";
  const [text, setText] = useState(() => (isList ? "" : plainText(block, kind)));
  const [lines, setLines] = useState<ListLine[]>(() => (isList ? parseListLines(block, kind === "todo" ? "todo" : "list") : []));
  const textRef = useRef<HTMLDivElement>(null);
  const lineRefs = useRef<(HTMLDivElement | null)[]>([]);
  const pendingFocus = useRef<SimpleFocus | null>(initialFocus ?? null);
  const applyingProgrammatic = useRef(false);

  useEffect(() => {
    const focus = pendingFocus.current;
    pendingFocus.current = null;
    if (!isList) {
      const el = textRef.current;
      if (!el) return;
      applyingProgrammatic.current = true;
      el.textContent = text;
      applyingProgrammatic.current = false;
      el.focus();
      setCaret(el, focus?.offset ?? text.length, focus?.endOffset);
      return;
    }
    lineRefs.current.forEach((el, index) => {
      if (!el) return;
      applyingProgrammatic.current = true;
      el.textContent = lines[index]?.text ?? "";
      applyingProgrammatic.current = false;
    });
    const lineIndex = Math.min(Math.max(focus?.line ?? 0, 0), Math.max(lines.length - 1, 0));
    const el = lineRefs.current[lineIndex];
    if (el) {
      el.focus();
      setCaret(el, focus?.offset ?? (lines[lineIndex]?.text.length ?? 0), focus?.endOffset);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!isList) {
      const el = textRef.current;
      if (el && el.textContent !== text) {
        applyingProgrammatic.current = true;
        el.textContent = text;
        applyingProgrammatic.current = false;
      }
      const focus = pendingFocus.current;
      if (focus && el) {
        pendingFocus.current = null;
        el.focus();
        setCaret(el, focus.offset ?? text.length, focus.endOffset);
      }
    } else {
      lineRefs.current.forEach((el, index) => {
        if (el && el.textContent !== (lines[index]?.text ?? "")) {
          applyingProgrammatic.current = true;
          el.textContent = lines[index]?.text ?? "";
          applyingProgrammatic.current = false;
        }
      });
      const focus = pendingFocus.current;
      if (focus) {
        pendingFocus.current = null;
        const lineIndex = Math.min(Math.max(focus.line ?? 0, 0), Math.max(lines.length - 1, 0));
        const el = lineRefs.current[lineIndex];
        if (el) {
          el.focus();
          setCaret(el, focus.offset ?? (lines[lineIndex]?.text.length ?? 0), focus.endOffset);
        }
      }
    }
  }, [text, lines, isList]);

  useEffect(() => {
    if (!insertRequest) return;
    if (insertRequest.line === undefined) {
      const next = `${text.slice(0, insertRequest.start)}${insertRequest.text}${text.slice(insertRequest.end)}`;
      pendingFocus.current = { offset: insertRequest.selectStart ?? insertRequest.start + insertRequest.text.length, endOffset: insertRequest.selectEnd };
      setText(next);
      onChangeSource(sourceFromText(next, kind, heading));
    } else {
      const target = lines[insertRequest.line];
      if (!target) return;
      const nextText = `${target.text.slice(0, insertRequest.start)}${insertRequest.text}${target.text.slice(insertRequest.end)}`;
      const nextLines = lines.map((line, i) => (i === insertRequest.line ? { ...line, text: nextText } : line));
      pendingFocus.current = { line: insertRequest.line, offset: insertRequest.selectStart ?? insertRequest.start + insertRequest.text.length, endOffset: insertRequest.selectEnd };
      setLines(nextLines);
      onChangeSource(serializeListLines(nextLines));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [insertRequest?.seq]);

  function focusLine(line: number, offset: number) {
    pendingFocus.current = { line, offset };
    setLines((current) => [...current]);
  }

  function emitText(next: string) {
    setText(next);
    onChangeSource(sourceFromText(next, kind, heading));
  }

  function emitLines(next: ListLine[]) {
    const renumbered = renumberOrdered(next);
    setLines(renumbered);
    onChangeSource(serializeListLines(renumbered));
  }

  /* List item tools (§7): add/delete/move act on the item subtree. */
  function addItem(index: number) {
    const { lines: next, insertedAt } = addListItemAfter(lines, index, (after) => ({
      prefix: nextListPrefix(after.prefix, kind === "todo" ? "todo" : "list"),
      text: "",
    }));
    emitLines(next);
    focusLine(insertedAt, 0);
  }

  function deleteItem(index: number) {
    const next = deleteListItem(lines, index);
    if (next.length === 0) {
      onDeleteEmpty();
      return;
    }
    emitLines(next);
    const target = Math.min(index, next.length - 1);
    focusLine(target, next[target]?.text.length ?? 0);
  }

  function moveItem(index: number, direction: -1 | 1, offset = 0) {
    const result = moveListItem(lines, index, direction);
    if (!result) return;
    emitLines(result.lines);
    focusLine(result.movedTo, offset);
  }

  function checkSlashAndCompletion(nextText: string, cursor: number, element: HTMLElement, line?: number) {
    const slash = slashQueryOf(nextText);
    if (slash !== null) onSlashQuery(slash, element);
    else onSlashClose();
    const completion = completionFromText(nextText, cursor, prefs);
    if (completion) onCompletion({ ...completion, line }, element);
    else onCompletionClose();
  }

  function handleShortcut(event: React.KeyboardEvent, value: string, lineIndex?: number): boolean {
    if (!prefs.mdShortcuts) return false;
    const trimmed = value.trim();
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
      if (!next) return false;
      event.preventDefault();
      onSlashClose();
      onCompletionClose();
      if (lineIndex === undefined) {
        onReplace([next], { blockOffset: 0, offset: next.length });
      } else if (kind === "list" && next.startsWith("1.")) {
        const converted = lines.map((line, index) => ({
          prefix: index === lineIndex ? "1. " : line.prefix,
          text: index === lineIndex ? "" : line.text,
        }));
        onReplace([serializeListLines(converted)], { blockOffset: 0, line: lineIndex, offset: 3 });
      } else {
        const nextLines = [...lines];
        nextLines[lineIndex] = {
          prefix: kind === "todo" ? "- [ ] " : next,
          text: "",
        };
        emitLines(nextLines);
      }
      return true;
    }
    if (event.key === "Enter" && trimmed === "```") {
      event.preventDefault();
      onConvertStructural("```\n\n```", { start: 3, end: 3 });
      return true;
    }
    if (event.key === "Enter" && trimmed === "---") {
      event.preventDefault();
      onReplace(["---"], { blockOffset: 0 });
      return true;
    }
    return false;
  }

  function handlePlainKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing) return;
    if (onSlashKey(event)) return;
    const el = event.currentTarget;
    const current = normalizeEditableText(el.innerText ?? el.textContent ?? "");
    const cursor = caretOffset(el);
    if (event.key === "Escape") {
      event.preventDefault();
      onSlashClose();
      onCompletionClose();
      (onEscape ?? onDone)();
      return;
    }
    if (event.key === "Enter" && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
      if (handleShortcut(event, current)) return;
      event.preventDefault();
      const before = current.slice(0, cursor);
      const after = current.slice(cursor);
      if (kind === "quote") {
        const lines = current.split("\n");
        const beforeLines = before.split("\n");
        const currentLine = beforeLines[beforeLines.length - 1] ?? "";
        if (!currentLine.trim()) {
          const quoteBefore = beforeLines.slice(0, -1).join("\n");
          const quoteSource = quoteBefore ? sourceFromText(quoteBefore, "quote", heading) : "";
          const paragraph = after.trim();
          onSlashClose();
          onCompletionClose();
          onReplace(paragraph ? [quoteSource, paragraph] : [quoteSource || ""], {
            blockOffset: paragraph ? 1 : 0,
            offset: 0,
          });
          void lines;
          return;
        }
        const next = `${before}\n${after}`;
        setText(next);
        pendingFocus.current = { offset: cursor + 1 };
        onChangeSource(sourceFromText(next, "quote", heading));
        return;
      }
      onSlashClose();
      onCompletionClose();
      const beforeSource = sourceFromText(before, kind, heading);
      const afterSource = after ? sourceFromText(after, "paragraph", "# ") : "";
      onReplace([beforeSource, afterSource], {
        blockOffset: 1,
        offset: 0,
      });
      return;
    }
    if (event.key === "Enter" && event.shiftKey) {
      event.preventDefault();
      const next = `${current.slice(0, cursor)}\n${current.slice(cursor)}`;
      setText(next);
      pendingFocus.current = { offset: cursor + 1 };
      onChangeSource(sourceFromText(next, kind, heading));
      return;
    }
    if (event.key === "Backspace" && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed) return;
      if (cursor !== 0) return;
      event.preventDefault();
      if (current === "") {
        onDeleteEmpty();
        return;
      }
      if (kind === "heading" || kind === "quote") {
        const plain = sourceFromText(current, "paragraph", "# ");
        onReplace([plain], { blockOffset: 0, offset: 0 });
        return;
      }
      if (canMergePrev) onMergePrev(current);
      return;
    }
    if (event.key === " ") {
      if (handleShortcut(event, current)) return;
    }
    if (event.key === "Enter") {
      if (handleShortcut(event, current)) return;
    }
  }

  function handlePlainInput() {
    if (applyingProgrammatic.current) return;
    const el = textRef.current;
    if (!el) return;
    const next = normalizeEditableText(el.innerText ?? el.textContent ?? "");
    const cursor = caretOffset(el);
    setText(next);
    onChangeSource(sourceFromText(next, kind, heading));
    checkSlashAndCompletion(next, cursor, el);
  }

  function handleLineInput(index: number) {
    if (applyingProgrammatic.current) return;
    const el = lineRefs.current[index];
    if (!el) return;
    const nextText = normalizeEditableText(el.innerText ?? el.textContent ?? "");
    const cursor = caretOffset(el);
    const next = lines.map((line, i) => (i === index ? { ...line, text: nextText } : line));
    setLines(next);
    onChangeSource(serializeListLines(next));
    checkSlashAndCompletion(nextText, cursor, el, index);
  }

  function handleLineKeyDown(event: React.KeyboardEvent<HTMLDivElement>, index: number) {
    if (event.nativeEvent.isComposing) return;
    if (onSlashKey(event)) return;
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && kind === "todo" && isTodoPrefix(lines[index].prefix)) {
      event.preventDefault();
      const nextLines = lines.map((line, i) =>
        i === index ? { ...line, prefix: toggleTodoPrefix(line.prefix) } : line,
      );
      emitLines(nextLines);
      focusLine(index, caretOffset(event.currentTarget));
      return;
    }
    if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault();
      moveItem(index, event.key === "ArrowUp" ? -1 : 1, caretOffset(event.currentTarget));
      return;
    }
    const el = event.currentTarget;
    const current = lines[index]?.text ?? "";
    const cursor = caretOffset(el);
    if (event.key === "Tab" && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      onSlashClose();
      onCompletionClose();
      const level = indentLevel(lines[index].prefix);
      const prevLevel = index > 0 ? indentLevel(lines[index - 1].prefix) : -1;
      const nextLevel = event.shiftKey
        ? Math.max(0, level - 1)
        : Math.min(level + 1, prevLevel + 1, 5);
      if (nextLevel === level) return;
      const nextLines = lines.map((line, i) =>
        i === index ? { ...line, prefix: setPrefixLevel(line.prefix, nextLevel) } : line,
      );
      emitLines(nextLines);
      focusLine(index, cursor);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      onSlashClose();
      onCompletionClose();
      (onEscape ?? onDone)();
      return;
    }
    if (event.key === "Enter" && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
      if (handleShortcut(event, current, index)) return;
      event.preventDefault();
      onSlashClose();
      onCompletionClose();
      if (!current.trim()) {
        const remaining = lines.filter((_, i) => i !== index);
        if (remaining.length === 0) {
          onReplace([""], { blockOffset: 0 });
          return;
        }
        onReplace([serializeListLines(remaining), ""], {
          blockOffset: 1,
          line: 0,
          offset: 0,
        });
        return;
      }
      const before = current.slice(0, cursor);
      const after = current.slice(cursor);
      const nextLine: ListLine = {
        prefix: nextListPrefix(lines[index].prefix, kind === "todo" ? "todo" : "list"),
        text: after,
      };
      const nextLines = [...lines];
      nextLines[index] = { ...lines[index], text: before };
      nextLines.splice(index + 1, 0, nextLine);
      emitLines(nextLines);
      focusLine(index + 1, 0);
      return;
    }
    if (event.key === "Enter" && event.shiftKey) {
      event.preventDefault();
      const nextText = `${current.slice(0, cursor)}\n${current.slice(cursor)}`;
      const nextLines = lines.map((line, i) => (i === index ? { ...line, text: nextText } : line));
      emitLines(nextLines);
      focusLine(index, cursor + 1);
      return;
    }
    if (event.key === "Backspace" && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed) return;
      if (cursor !== 0) return;
      event.preventDefault();
      if (!current) {
        const nextLines = lines.filter((_, i) => i !== index);
        if (nextLines.length === 0) {
          onDeleteEmpty();
          return;
        }
        emitLines(nextLines);
        const target = index > 0 ? index - 1 : 0;
        focusLine(target, index > 0 ? (nextLines[target]?.text.length ?? 0) : 0);
        return;
      }
      if (index === 0) {
        if (canMergePrev) onMergePrev(current);
        return;
      }
      const prev = lines[index - 1];
      const merged: ListLine = { ...prev, text: `${prev.text}${current}` };
      const nextLines = [...lines];
      nextLines[index - 1] = merged;
      nextLines.splice(index, 1);
      emitLines(nextLines);
      focusLine(index - 1, prev.text.length);
      return;
    }
    if (event.key === " ") {
      if (handleShortcut(event, current, index)) return;
    }
  }

  function handlePaste(event: React.ClipboardEvent, lineIndex?: number) {
    const plain = event.clipboardData.getData("text/plain");
    if (!plain) return;
    event.preventDefault();
    const normalized = plain.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const pastedLines = normalized.split("\n");
    onSlashClose();
    onCompletionClose();
    if (lineIndex === undefined) {
      const el = textRef.current;
      if (!el) return;
      const current = normalizeEditableText(el.innerText ?? el.textContent ?? "");
      const { start, end } = selectionOffsets(el);
      const before = current.slice(0, start);
      const after = current.slice(end);
      if (pastedLines.length === 1) {
        const next = `${before}${normalized}${after}`;
        emitText(next);
        pendingFocus.current = { offset: start + normalized.length };
        return;
      }
      const first = pastedLines[0];
      const last = pastedLines[pastedLines.length - 1];
      const middleLines = pastedLines.slice(1, -1);
      const middleSources = middleLines.length > 0 ? parsePastedText(middleLines.join("\n")) : [];
      const firstSource = sourceFromText(`${before}${first}`, kind, heading);
      const lastSource = sourceFromText(`${last}${after}`, kind, heading);
      const sources = [firstSource, ...middleSources, lastSource];
      onReplace(sources, { blockOffset: sources.length - 1, offset: last.length });
      return;
    }
    const el = lineRefs.current[lineIndex];
    if (!el) return;
    const current = lines[lineIndex]?.text ?? "";
    const { start, end } = selectionOffsets(el);
    const before = current.slice(0, start);
    const after = current.slice(end);
    if (pastedLines.length === 1) {
      const nextText = `${before}${normalized}${after}`;
      const nextLines = lines.map((line, i) => (i === lineIndex ? { ...line, text: nextText } : line));
      emitLines(nextLines);
      focusLine(lineIndex, start + normalized.length);
      return;
    }
    const first = pastedLines[0];
    const last = pastedLines[pastedLines.length - 1];
    const middle = pastedLines.slice(1, -1);
    const basePrefix = lines[lineIndex]?.prefix ?? (kind === "todo" ? "- [ ] " : "- ");
    const nextLines = [...lines];
    nextLines[lineIndex] = { ...lines[lineIndex], text: `${before}${first}` };
    const inserted: ListLine[] = [];
    for (const lineText of middle) {
      inserted.push({ prefix: nextListPrefix(basePrefix, kind === "todo" ? "todo" : "list"), text: lineText });
    }
    inserted.push({ prefix: nextListPrefix(basePrefix, kind === "todo" ? "todo" : "list"), text: `${last}${after}` });
    nextLines.splice(lineIndex + 1, 0, ...inserted);
    emitLines(nextLines);
    focusLine(lineIndex + inserted.length, last.length);
  }

  const wrapperProps = {
    onBlur: (event: React.FocusEvent<HTMLDivElement>) => {
      const next = event.relatedTarget as Element | null;
      if (next?.closest?.(".slash-pop, .completion-menu, .sel-toolbar, [data-slot^='context-menu']")) return;
      if (next && event.currentTarget.contains(next)) return;
      onDone();
    },
  };

  if (!isList) {
    return (
      <div className="simple-editor" {...wrapperProps}>
        <div
          ref={textRef}
          className={cn(
            "simple-editable",
            `simple-${kind}`,
            kind === "heading" && `simple-heading-${Math.min(6, Math.max(1, headingPrefix(block).trim().length))}`,
            text === "" && "ed-empty",
          )}
          data-ph={placeholderFor(kind, heading, lang)}
          contentEditable
          suppressContentEditableWarning
          spellCheck={prefs.spellcheck}
          role="textbox"
          aria-label={tr(lang, "编辑块", "Edit block")}
          onInput={handlePlainInput}
          onKeyDown={handlePlainKeyDown}
          onPaste={handlePaste}
        />
      </div>
    );
  }

  const foldItems = lines.map((line) => ({ level: indentLevel(line.prefix), text: line.text }));
  const foldOccurrenceList = foldOccurrences(foldItems);
  const foldKeys = foldItems.map(
    (item, i) => `l:${foldKey(item.level, item.text, foldOccurrenceList[i])}`,
  );
  const foldHidden = new Set<number>();
  {
    let foldLevel: number | null = null;
    foldItems.forEach((item, i) => {
      if (foldLevel !== null && item.level <= foldLevel) foldLevel = null;
      if (foldLevel !== null) {
        foldHidden.add(i);
        return;
      }
      if (listHasChildren(lines, i) && folded?.has(foldKeys[i])) foldLevel = item.level;
    });
  }

  return (
    <div className={cn("simple-editor", "simple-list-editor", kind === "todo" && "todo")} {...wrapperProps}>
      {lines.map((line, index) => {
        const todo = kind === "todo" && isTodoPrefix(line.prefix);
        const level = indentLevel(line.prefix);
        const hasChildren = listHasChildren(lines, index);
        const isFolded = Boolean(folded?.has(foldKeys[index]));
        return (
          <div
            key={index}
            className={cn(
              "simple-list-line",
              todo && todoChecked(line.prefix) && "done",
              foldHidden.has(index) && "list-fold-hidden",
            )}
            data-level={level}
            style={{ marginLeft: level * 24 }}
          >
            {hasChildren && onToggleFold && (
              <button
                type="button"
                className="list-fold-btn"
                aria-expanded={!isFolded}
                aria-label={tr(lang, isFolded ? "展开子项" : "折叠子项", isFolded ? "Expand children" : "Collapse children")}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onToggleFold(foldKeys[index])}
              >
                {isFolded ? <ChevronRight className="size-3.5" /> : <ChevronDown className="size-3.5" />}
              </button>
            )}
            {todo ? (
              <Checkbox
                className={cn("simple-todo-box", todoChecked(line.prefix) && "done")}
                checked={todoChecked(line.prefix)}
                aria-label={tr(lang, "切换待办状态", "Toggle task")}
                onMouseDown={(event) => event.preventDefault()}
                onCheckedChange={() => {
                  const nextLines = lines.map((item, i) =>
                    i === index ? { ...item, prefix: toggleTodoPrefix(item.prefix) } : item,
                  );
                  emitLines(nextLines);
                }}
              />
            ) : (
              <span className="simple-list-marker" aria-hidden="true">
                {markerLabel(line.prefix, kind)}
              </span>
            )}
            <div
              ref={(el) => {
                lineRefs.current[index] = el;
              }}
              className={cn("simple-editable", "simple-list-text", `simple-${kind}`, line.text === "" && "ed-empty")}
              data-ph={placeholderFor(kind, heading, lang)}
              data-line={index}
              contentEditable
              suppressContentEditableWarning
              spellCheck={prefs.spellcheck}
              role="textbox"
              aria-label={tr(lang, "编辑列表项", "Edit list item")}
              onInput={() => handleLineInput(index)}
              onKeyDown={(event) => handleLineKeyDown(event, index)}
              onPaste={(event) => handlePaste(event, index)}
            />
            <div className="list-item-tools" role="toolbar" aria-label={tr(lang, "列表项工具", "List item tools")}>
              <button
                type="button"
                title={tr(lang, "在下方加项", "Add item below")}
                aria-label={tr(lang, "在下方加项", "Add item below")}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => addItem(index)}
              >
                <Plus className="size-3.5" />
              </button>
              <button
                type="button"
                title={tr(lang, "上移项（Alt+↑）", "Move item up (Alt+↑)")}
                aria-label={tr(lang, "上移项", "Move item up")}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => moveItem(index, -1)}
              >
                <ArrowUp className="size-3.5" />
              </button>
              <button
                type="button"
                title={tr(lang, "下移项（Alt+↓）", "Move item down (Alt+↓)")}
                aria-label={tr(lang, "下移项", "Move item down")}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => moveItem(index, 1)}
              >
                <ArrowDown className="size-3.5" />
              </button>
              <button
                type="button"
                className="danger"
                title={tr(lang, "删除项（含子项，可撤销）", "Delete item with children (undoable)")}
                aria-label={tr(lang, "删除项", "Delete item")}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => deleteItem(index)}
              >
                <Trash2 className="size-3.5" />
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
