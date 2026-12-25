import { useEffect, useMemo, useRef } from "react";
import { tr } from "@/lib/i18n";
import type { Lang } from "@/lib/i18n";
import type { BlockKind } from "@/lib/blocks";
import { structuralLabel } from "@/lib/blocks";
import { cn } from "@/lib/utils";

export type SourceSelection = { start: number; end: number };

type Props = {
  value: string;
  onChange: (next: string) => void;
  onCommit: (value: string) => void;
  lang: Lang;
  kind?: BlockKind;
  label?: string;
  hint?: string;
  className?: string;
  minHeight?: number;
  initialSelection?: SourceSelection | null;
  showHeader?: boolean;
  doneLabel?: string;
  onTextarea?: (el: HTMLTextAreaElement | null) => void;
  insertRequest?: { text?: string; action?: "tab"; seq: number } | null;
  onDeleteBlock?: () => void;
};

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function highlightInline(line: string): string {
  let html = escapeHtml(line);
  html = html.replace(/(`[^`]+`)/g, '<span class="tok-code">$1</span>');
  html = html.replace(/(\*\*[^*]+\*\*)/g, '<span class="tok-strong">$1</span>');
  html = html.replace(/(!?\[\[[^\]]+\]\])/g, '<span class="tok-wiki">$1</span>');
  html = html.replace(/(#[^\s#]+)/g, '<span class="tok-tag">$1</span>');
  html = html.replace(/(\/\/.*)$/g, '<span class="tok-comment">$1</span>');
  return html;
}

function highlightMarkdown(source: string): string {
  return source
    .split("\n")
    .map((line) => {
      const trimmed = line.trimStart();
      if (/^(```|~~~)/.test(trimmed)) {
        return `<span class="tok-fence">${escapeHtml(line)}</span>`;
      }
      if (/^\$\$/.test(trimmed) || /^\$\$$/.test(trimmed)) {
        return `<span class="tok-math">${escapeHtml(line)}</span>`;
      }
      if (/^>\s*\[![A-Za-z0-9_-]+\]/.test(trimmed)) {
        return `<span class="tok-callout">${escapeHtml(line)}</span>`;
      }
      if (/^\|?\s*:?-{3,}/.test(trimmed) && trimmed.includes("-")) {
        return `<span class="tok-table-sep">${escapeHtml(line)}</span>`;
      }
      if (/^#{1,6}\s/.test(trimmed)) {
        const match = line.match(/^(\s*#{1,6}\s)(.*)$/);
        if (match) return `<span class="tok-heading">${escapeHtml(match[1])}</span>${highlightInline(match[2])}`;
      }
      if (/^(\s*)(?:[-*+]|\d+\.)\s/.test(line)) {
        const match = line.match(/^(\s*(?:[-*+]|\d+\.)\s)(.*)$/);
        if (match) return `<span class="tok-list">${escapeHtml(match[1])}</span>${highlightInline(match[2])}`;
      }
      if (trimmed.startsWith("|")) {
        return highlightInline(line).replace(/\|/g, '<span class="tok-pipe">|</span>');
      }
      if (trimmed.startsWith(">")) {
        const match = line.match(/^(\s*>\s?)(.*)$/);
        if (match) return `<span class="tok-quote">${escapeHtml(match[1])}</span>${highlightInline(match[2])}`;
      }
      return highlightInline(line);
    })
    .join("\n");
}

type CellRange = { rawStart: number; rawEnd: number; start: number; end: number };

export function tableCellRanges(value: string): CellRange[] {
  const ranges: CellRange[] = [];
  let offset = 0;
  for (const line of value.split("\n")) {
    const lineStart = offset;
    offset += line.length + 1;
    if (!/^\s*\|/.test(line)) continue;
    if (/^\s*\|[\s:|-]+\|?\s*$/.test(line)) continue;
    const pipes: number[] = [];
    for (let i = 0; i < line.length; i += 1) {
      if (line[i] === "|" && line[i - 1] !== "\\") pipes.push(i);
    }
    for (let j = 0; j + 1 < pipes.length; j += 1) {
      const rawStart = lineStart + pipes[j] + 1;
      const rawEnd = lineStart + pipes[j + 1];
      const inner = value.slice(rawStart, rawEnd);
      const lead = inner.length - inner.replace(/^\s+/, "").length;
      const trail = inner.length - inner.replace(/\s+$/, "").length;
      ranges.push({
        rawStart,
        rawEnd,
        start: rawStart + lead,
        end: Math.max(rawStart + lead, rawEnd - trail),
      });
    }
  }
  return ranges;
}

function setNativeValue(textarea: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  if (setter) setter.call(textarea, value);
  else textarea.value = value;
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

function applyTableTab(textarea: HTMLTextAreaElement, backwards: boolean, first = false): boolean {
  const ranges = tableCellRanges(textarea.value);
  if (ranges.length === 0) return false;
  const caret = textarea.selectionStart;
  let index = -1;
  ranges.forEach((range, i) => {
    if (caret >= range.rawStart && caret <= range.rawEnd) index = i;
  });
  let next = first ? 0 : index + (backwards ? -1 : 1);
  if (next < 0) next = 0;
  if (next >= ranges.length) {
    if (backwards) {
      next = ranges.length - 1;
    } else {
      const lines = textarea.value.replace(/\n$/, "").split("\n");
      let cols = 0;
      for (const line of lines) {
        if (/^\s*\|/.test(line)) cols = Math.max(cols, line.split("|").length - 2);
      }
      cols = cols || 3;
      const row = `| ${Array(cols).fill(" ").join(" | ")} |`;
      const updated = `${textarea.value.replace(/\n$/, "")}\n${row}`;
      const newRanges = tableCellRanges(updated);
      const target = newRanges[newRanges.length - cols];
      setNativeValue(textarea, updated);
      if (target) {
        requestAnimationFrame(() => {
          textarea.focus();
          textarea.setSelectionRange(target.start, target.end);
        });
      }
      return true;
    }
  }
  const target = ranges[next];
  if (target) {
    textarea.focus();
    textarea.setSelectionRange(target.start, target.end);
  }
  return true;
}

function isCalloutEmpty(value: string): boolean {
  const lines = value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return true;
  if (lines.length > 1) return false;
  return /^>\s*\[![A-Za-z0-9_-]+\]\s*$/.test(lines[0]);
}

function insertAtCaret(textarea: HTMLTextAreaElement, text: string) {
  const start = textarea.selectionStart;
  const end = textarea.selectionEnd;
  const next = `${textarea.value.slice(0, start)}${text}${textarea.value.slice(end)}`;
  const caret = start + text.length;
  setNativeValue(textarea, next);
  requestAnimationFrame(() => {
    textarea.focus();
    textarea.setSelectionRange(caret, caret);
  });
}

export function SourceEditor({
  value,
  onChange,
  onCommit,
  lang,
  kind,
  label,
  hint,
  className,
  minHeight = 56,
  initialSelection = null,
  showHeader = false,
  doneLabel,
  onTextarea,
  insertRequest,
  onDeleteBlock,
}: Props) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const highlightRef = useRef<HTMLPreElement>(null);
  const committedRef = useRef(false);
  const latestValueRef = useRef(value);
  latestValueRef.current = value;
  const highlighted = useMemo(() => highlightMarkdown(value), [value]);

  useEffect(() => {
    committedRef.current = false;
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.focus();
    if (initialSelection) {
      const max = textarea.value.length;
      const start = Math.min(initialSelection.start, max);
      const end = Math.min(initialSelection.end, max);
      textarea.setSelectionRange(start, end);
    } else if (kind === "table") {
      applyTableTab(textarea, false, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = `${Math.max(textarea.scrollHeight, minHeight)}px`;
  }, [value, minHeight]);

  useEffect(() => {
    onTextarea?.(textareaRef.current);
    return () => onTextarea?.(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!insertRequest) return;
    const textarea = textareaRef.current;
    if (!textarea) return;
    if (insertRequest.action === "tab") {
      if (kind === "table" && applyTableTab(textarea, false)) return;
      insertAtCaret(textarea, "  ");
      return;
    }
    if (insertRequest.text) insertAtCaret(textarea, insertRequest.text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [insertRequest?.seq]);

  function commitOnce(next: string) {
    if (committedRef.current) return;
    committedRef.current = true;
    onCommit(next);
  }

  const resolvedLabel = label ?? (kind ? `${structuralLabel(kind, lang)} · ${tr(lang, "原文", "Source")}` : tr(lang, "Markdown 原文", "Markdown source"));
  const resolvedHint =
    hint ??
    (kind === "table"
      ? tr(lang, "Tab 跳格 · 改行列就是改文本 · Esc 回渲染", "Tab between cells · edit rows/columns as text · Esc to render")
      : tr(lang, "Markdown 原文 · Esc 或点完成回渲染", "Markdown source · Esc or Done to render"));

  const textarea = (
    <div className="blk-src-editor">
      <pre ref={highlightRef} className="blk-src-highlight" aria-hidden="true" dangerouslySetInnerHTML={{ __html: `${highlighted}\n` }} />
      <textarea
        ref={textareaRef}
        className={cn("blk-src-ta", className)}
        value={value}
        spellCheck={false}
        aria-label={resolvedLabel}
        onChange={(event) => {
          latestValueRef.current = event.target.value;
          onChange(event.target.value);
        }}
        onScroll={(event) => {
          const pre = highlightRef.current;
          if (!pre) return;
          pre.scrollTop = event.currentTarget.scrollTop;
          pre.scrollLeft = event.currentTarget.scrollLeft;
        }}
        onBlur={(event) => {
          const next = event.relatedTarget as Element | null;
          if (next?.closest?.(".blk-src")) return;
          commitOnce(latestValueRef.current);
        }}
        onKeyDown={(event) => {
          if (
            event.key === "Backspace" &&
            kind === "callout" &&
            event.currentTarget.selectionStart === event.currentTarget.selectionEnd
          ) {
            const textarea = event.currentTarget;
            const caret = textarea.selectionStart;
            const value = latestValueRef.current;
            const lineStart = value.lastIndexOf("\n", caret - 1) + 1;
            const nextNewline = value.indexOf("\n", caret);
            const lineEnd = nextNewline === -1 ? value.length : nextNewline;
            const line = value.slice(lineStart, lineEnd);
            if (/^\s*>\s*$/.test(line) && caret >= lineStart && caret <= lineEnd) {
              event.preventDefault();
              const removeStart = lineStart > 0 ? lineStart - 1 : lineStart;
              const next = value.slice(0, removeStart) + value.slice(lineEnd);
              latestValueRef.current = next;
              setNativeValue(textarea, next);
              requestAnimationFrame(() => {
                textarea.focus();
                textarea.setSelectionRange(removeStart, removeStart);
              });
              return;
            }
          }
          if (
            event.key === "Backspace" &&
            kind === "callout" &&
            event.currentTarget.selectionStart === 0 &&
            event.currentTarget.selectionEnd === 0 &&
            isCalloutEmpty(latestValueRef.current) &&
            onDeleteBlock
          ) {
            event.preventDefault();
            onDeleteBlock();
            return;
          }
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            commitOnce(latestValueRef.current);
            return;
          }
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            commitOnce(latestValueRef.current);
            return;
          }
          if (event.key === "Tab" && !event.metaKey && !event.ctrlKey && !event.altKey) {
            event.preventDefault();
            if (kind === "table" && applyTableTab(event.currentTarget, event.shiftKey)) return;
            insertAtCaret(event.currentTarget, "  ");
          }
        }}
      />
    </div>
  );

  if (!showHeader) return textarea;
  return (
    <div className="blk-src">
      <div className="blk-src-head">
        <span className="bs-t">{resolvedLabel}</span>
        <span className="bs-hint">{resolvedHint}</span>
        <button
          type="button"
          className="btn btn-primary bs-done"
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => commitOnce(latestValueRef.current)}
        >
          {doneLabel ?? tr(lang, "完成", "Done")}
        </button>
      </div>
      {textarea}
    </div>
  );
}
