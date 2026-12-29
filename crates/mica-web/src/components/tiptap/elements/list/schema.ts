import type { EditorHostRef } from "../../host";
import { ReactNodeViewRenderer } from "@tiptap/react";
import { makeTaskItemView } from "./ui";
import type { JSONContent, MarkdownParseHelpers, MarkdownToken } from "@tiptap/core";
import { BulletList } from "@tiptap/extension-bullet-list";
import { ListItem } from "@tiptap/extension-list-item";
import { OrderedList } from "@tiptap/extension-ordered-list";
import { TaskList } from "@tiptap/extension-task-list";
import { TaskItem } from "@tiptap/extension-task-item";

// ------------------------------------------------------------ list fixes
// The block tokenizers for linkCard/tocBlock fire inside list items too
// (marked lexes item content as blocks), producing a block atom inside
// the item; the serializer then emits an empty first line plus an
// indented atom and the structure drifts looser on every save. The
// tokenizer API cannot see its context, so list item parsing demotes
// those tokens to a paragraph with the inline form instead: a lone
// link/URL/[[toc]] in a list item stays inline, top-level ones still
// become cards/TOC blocks.
export function demoteBlockAtoms(
  tokens: MarkdownToken[],
  helpers: MarkdownParseHelpers,
): MarkdownToken[] {
  return tokens.map((token) => {
    if (token.type !== "linkCard" && token.type !== "tocBlock") return token;
    const raw = token.raw ?? "";
    return {
      type: "paragraph",
      raw,
      text: raw,
      tokens: helpers.tokenizeInline?.(raw) ?? [],
    };
  });
}

function isSingleEmptyParagraph(node: JSONContent): boolean {
  return (
    node.content?.length === 1 &&
    node.content[0].type === "paragraph" &&
    !node.content[0].content?.length
  );
}

/**
 * The stock list-item renderer joins non-paragraph children with a
 * single newline, so a horizontal rule inside an item is emitted as
 * `- a\n  ---`, which re-parses as a setext heading and the rule
 * disappears on the second save. Blank lines around the rule keep it
 * a rule inside the item.
 */
function blankLinesAroundRule(output: string): string {
  const lines = output.split("\n");
  const result: string[] = [];
  let fence: string | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fenceMatch = /^[ \t]*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch && (!fence || fenceMatch[1][0] === fence)) {
      fence = fence ? null : fenceMatch[1][0];
    }
    // A nested empty item (`  -`) needs the same treatment: tight
    // against the parent text it re-parses as a setext underline.
    const isRule = !fence && (/^[ ]*---[ ]*$/.test(line) || /^[ ]+-$/.test(line)) && i > 0;
    if (isRule && result[result.length - 1]?.trim()) result.push("");
    result.push(line);
    if (isRule && (i === lines.length - 1 || lines[i + 1].trim())) result.push("");
  }
  return result.join("\n");
}

/**
 * An empty paragraph inside a list item renders as an indented
 * spaces-only line (`- a\n\n  \n- b`): trailing whitespace in the
 * file, and each save re-derives it. Blank lines carry no indent
 * outside fenced code, where spaces are literal content.
 */
export function stripBlankLineIndent(output: string): string {
  let fence: string | null = null;
  return output
    .split("\n")
    .map((line) => {
      const fenceMatch = /^[ \t]*(`{3,}|~{3,})/.exec(line);
      if (fenceMatch && (!fence || fenceMatch[1][0] === fence)) {
        fence = fence ? null : fenceMatch[1][0];
        return line;
      }
      return fence ? line : line.replace(/^[ \t]+$/, "");
    })
    .join("\n");
}

/**
 * The stock ordered-list renderer computes markers as
 * `(start || 1) - 1 + index`, so a list starting at 0 serialises
 * from 1. Renumber the rendered marker back down by one; when the
 * marker shrinks a digit (10. -> 9.) continuation lines lose the
 * extra indent column the wider marker imposed.
 */
function renumberZeroStartItem(output: string, index: number): string {
  const rendered = index + 1;
  const marker = `${rendered}.`;
  if (!output.startsWith(marker)) return output;
  const correct = `${index}.`;
  let result = correct + output.slice(marker.length);
  if (correct.length < marker.length) {
    result = result
      .split("\n")
      .map((line, lineIndex) =>
        lineIndex > 0 && line.startsWith(" ".repeat(marker.length + 1))
          ? line.slice(1)
          : line,
      )
      .join("\n");
  }
  return result;
}

export function makeListItem() {
  return ListItem.extend({
    parseMarkdown(token, helpers) {
      return (
        this.parent?.(
          { ...token, tokens: demoteBlockAtoms(token.tokens ?? [], helpers) },
          helpers,
        ) ?? []
      );
    },
    renderMarkdown(node, helpers, ctx) {
      let output = this.parent?.(node, helpers, ctx) ?? "";
      if (isSingleEmptyParagraph(node)) {
        // `- ` (trailing space) re-parses as a loose list and gains a
        // blank line on the next save; bare `-` is stable. The nested
        // form renders `- &nbsp;`, which re-parses as literal text.
        output = output.replace(/^- (?:&nbsp;)?$/, "-");
      }
      if (
        ctx?.parentType === "orderedList" &&
        (ctx.meta?.parentAttrs as { start?: number } | undefined)?.start === 0
      ) {
        output = renumberZeroStartItem(output, ctx.index ?? 0);
      }
      output = stripBlankLineIndent(blankLinesAroundRule(output));
      return output;
    },
  });
}

/**
 * An empty task item (`- [ ]` with nothing after the checkbox) is not
 * recognised as a task by marked or the task-list tokenizer (both
 * require whitespace after `]`), so it used to degrade to a bullet
 * item containing literal `[ ]` text — and poisoned the following
 * task item through the mixed-list split. Two wrappers fix it:
 * makeTaskList pads the checkbox line so the stock tokenizer accepts
 * it when the list starts with a task, and makeBulletList regroups
 * empty task items that reach it through a plain-first list.
 */
function emptyTaskChecked(item: MarkdownToken): boolean | null {
  const first = item.tokens?.[0];
  if (!first || (first.type !== "text" && first.type !== "paragraph")) return null;
  const match = /^\[([ xX])\]$/.exec((first.text ?? "").trim());
  return match ? match[1].toLowerCase() === "x" : null;
}

export function makeBulletList() {
  return BulletList.extend({
    parseMarkdown(token, helpers) {
      const items = token.items ?? [];
      if (!items.some((item) => emptyTaskChecked(item) !== null)) {
        return this.parent?.(token, helpers) ?? [];
      }
      const groups: { task: boolean; items: MarkdownToken[] }[] = [];
      for (const item of items) {
        const task = emptyTaskChecked(item) !== null;
        const last = groups[groups.length - 1];
        if (last && last.task === task) last.items.push(item);
        else groups.push({ task, items: [item] });
      }
      return groups.flatMap((group) => {
        if (!group.task) {
          const parsed = this.parent?.({ ...token, items: group.items }, helpers);
          return parsed ? [parsed as JSONContent] : [];
        }
        return [
          {
            type: "taskList",
            content: group.items.map((item) => ({
              type: "taskItem",
              attrs: { checked: emptyTaskChecked(item) ?? false },
              content: [
                { type: "paragraph", content: [] },
                ...helpers.parseChildren(
                  demoteBlockAtoms((item.tokens ?? []).slice(1), helpers),
                ),
              ],
            })),
          } as JSONContent,
        ];
      });
    },
  });
}

type StockTokenizer = {
  tokenize: (
    src: string,
    tokens: MarkdownToken[],
    lexer: Parameters<NonNullable<typeof TaskList.config.markdownTokenizer>["tokenize"]>[2],
  ) => MarkdownToken | undefined;
};
const stockTaskListTokenizer = (
  TaskList as unknown as { config: { markdownTokenizer: StockTokenizer } }
).config.markdownTokenizer;

/** Pad `- [ ]` at end of line to `- [ ] `, skipping fenced code. */
function padEmptyTaskLines(src: string): string {
  let fence: string | null = null;
  return src
    .split("\n")
    .map((line) => {
      const fenceMatch = /^[ \t]*(`{3,}|~{3,})/.exec(line);
      if (fenceMatch && (!fence || fenceMatch[1][0] === fence)) {
        fence = fence ? null : fenceMatch[1][0];
        return line;
      }
      if (fence) return line;
      return /^([ ]{0,4}[-+*][ \t]+\[[ xX]\])$/.test(line) ? `${line} ` : line;
    })
    .join("\n");
}

export function makeTaskList() {
  return TaskList.extend({
    markdownTokenizer: {
      name: "taskList",
      level: "block",
      // Report where the task line starts, after any blank lines:
      // returning 0 with a leading-\s* match swallowed the empty
      // paragraphs before a task list into its raw, and returning
      // -1 let marked's list tokenizer do the same. Blank lines
      // belong to the space token.
      start: (src: string) => {
        const match = /^(?:\n[ \t]*)*/.exec(src);
        const rest = src.slice(match?.[0].length ?? 0);
        return /^[ ]{0,3}[-+*][ \t]+\[[ xX]\](?:[ \t]+|[ \t]*\n|[ \t]*$)/.test(rest)
          ? (match?.[0].length ?? 0)
          : -1;
      },
      tokenize(src, tokens, lexer) {
        // Block extensions run before marked's space tokenizer, and
        // the stock task tokenizer's leading \s* would swallow the
        // blank lines before the list (and their empty paragraphs).
        // Hand them back as an explicit space token first.
        const leading = /^(?:\n[ \t]*)+/.exec(src);
        if (leading) {
          const rest = src.slice(leading[0].length);
          if (/^[ ]{0,3}[-+*][ \t]+\[[ xX]\]/.test(rest)) {
            return { type: "space", raw: leading[0] };
          }
        }
        const padded = padEmptyTaskLines(src);
        const result = stockTaskListTokenizer.tokenize(padded, tokens, lexer);
        if (!result) return result;
        // The stock tokenizer swallows the blank lines after the
        // list (or just the first newline of the gap) into its raw,
        // so the implicit-empty-paragraph logic undercounts them
        // and the gap shrinks on every save. Hand every trailing
        // newline back to the lexer as part of the space token.
        if (result.raw && padded.slice(result.raw.length).startsWith("\n")) {
          result.raw = result.raw.replace(/(?:\n[ \t]*)+$/, "");
        }
        if (padded === src) return result;
        // result.raw is measured in the padded source; marked advances
        // by raw.length in the original, so map the consumed length
        // back line by line (padded lines are one char longer).
        const rawLines = (result.raw ?? "").split("\n");
        const srcLines = src.split("\n");
        let consumed = 0;
        for (let i = 0; i < rawLines.length; i += 1) {
          const srcLine = srcLines[i] ?? "";
          consumed +=
            rawLines[i] === `${srcLine} ` ? srcLine.length : rawLines[i].length;
          if (i < rawLines.length - 1) consumed += 1;
        }
        result.raw = src.slice(0, consumed);
        return result;
      },
    },
    renderMarkdown(node, helpers, ctx) {
      // The stock renderer can leave trailing blank lines after the
      // last item; joined with the next block's separator they made
      // the gap shrink by one blank line on every save.
      return (this.parent?.(node, helpers, ctx) ?? "").replace(/\n+$/, "");
    },
  });
}

/**
 * Ordered lists starting at 0. The stock tokenizer and parser both
 * compute `start || 1`, so `0. zero` parsed as start 1 and the
 * dialog's 0 could never be written back. The raw first line still
 * carries the real marker, so parse recovers it from there; the
 * list-item renderer renumbers markers when start is 0.
 */
const stockOrderedListTokenizer = (
  OrderedList as unknown as { config: { markdownTokenizer: StockTokenizer } }
).config.markdownTokenizer;

export function makeOrderedList() {
  return OrderedList.extend({
    markdownTokenizer: {
      name: "orderedList",
      level: "block",
      start: () => -1,
      tokenize(src, tokens, lexer) {
        const result = stockOrderedListTokenizer.tokenize(src, tokens, lexer);
        if (!result) return result;
        // Same blank-line hand-back as the task list: trailing
        // newlines in the raw undercount the gap before the next
        // block (notably a following task list).
        if (result.raw && src.slice(result.raw.length).startsWith("\n")) {
          result.raw = result.raw.replace(/(?:\n[ \t]*)+$/, "");
        }
        return result;
      },
    },
    parseMarkdown(token, helpers) {
      const parsed = this.parent?.(token, helpers);
      const node = Array.isArray(parsed) ? parsed[0] : parsed;
      if (!node || typeof node !== "object") return parsed ?? [];
      const firstRaw = token.items?.[0]?.raw ?? token.raw ?? "";
      if (/^\s*0[.)][ \t]/.test(firstRaw) || /^\s*0[.)]$/.test(firstRaw.trim())) {
        return {
          ...node,
          attrs: { ...(node as JSONContent).attrs, start: 0 },
        } as JSONContent;
      }
      return parsed ?? [];
    },
    renderMarkdown(node, helpers, ctx) {
      return (this.parent?.(node, helpers, ctx) ?? "").replace(/\n+$/, "");
    },
  });
}

/**
 * The stock table renderer wraps its output in newlines; the block
 * joiner adds its own separator, so a table at the top gained a
 * leading blank line and two adjacent tables grew one more blank
 * line on every save. Trim to the table itself.
 */

export function makeTaskItem(hostRef: EditorHostRef) {
  return TaskItem.extend({
    addNodeView() {
      return ReactNodeViewRenderer(makeTaskItemView(hostRef));
    },
    parseMarkdown(token, helpers) {
      // Block atoms (link card / TOC) nested under a task item demote
      // to an inline paragraph, same as in plain list items below.
      const nested = token.nestedTokens as MarkdownToken[] | undefined;
      return (
        this.parent?.(
          nested ? { ...token, nestedTokens: demoteBlockAtoms(nested, helpers) } : token,
          helpers,
        ) ?? []
      );
    },
    renderMarkdown(node, helpers, host) {
      return stripBlankLineIndent(this.parent?.(node, helpers, host) ?? "");
    },
  });
}
