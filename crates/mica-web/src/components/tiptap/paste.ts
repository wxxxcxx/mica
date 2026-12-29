// Paste handling for the block editor, shared by Cmd/Ctrl+V
// (editorProps.handlePaste) and the block menu's Paste item so both
// honour the drop context:
//
// - code block / math / inline code: literal plain text, never parsed
// - table cell: inline content only, never nested block structure;
//   TSV distributes over cells instead (tile/expand, see ./elements/table/model)
// - TSV (spreadsheet copy): a real table, cell text verbatim
// - rich text (HTML with actual formatting): formatting preserved
//   (Notion behaviour), including style-based bold/italic from
//   Word/Google Docs
// - Markdown: parsed only on strong signals — paired inline delimiters
//   or block markers — so ordinary prose containing `*_`~[` is not
//   mangled, while a single line of inline Markdown does parse
// - a single URL pasted over a text selection links the selected text
//   instead of replacing it (Notion/AFFiNE behaviour)
import type { Editor, JSONContent } from "@tiptap/core";
import { DOMParser as PmDomParser } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { cellSelectionInfo, pasteTsvIntoTable } from "./elements/table/model";

// ------------------------------------------------------------------- TSV

/**
 * Parse spreadsheet TSV. Quoted fields (Excel/Sheets wrap a cell in
 * `"…"` when it contains a tab, newline, or quote; inner quotes double)
 * keep their content verbatim — splitting naively on tabs/newlines
 * shreds them. Unquoted fields are not trimmed and quotes inside them
 * stay literal. Returns null unless the text is a rectangular grid of
 * at least two columns.
 */
export function parseTsv(text: string): string[][] | null {
  if (!text.includes("\t")) return null;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let i = 0;
  const endField = () => {
    row.push(field);
    field = "";
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };
  while (i < text.length) {
    const char = text[i];
    if (char === '"' && field === "") {
      // Quoted field: consume until the closing quote.
      i += 1;
      let closed = false;
      while (i < text.length) {
        if (text[i] === '"') {
          if (text[i + 1] === '"') {
            field += '"';
            i += 2;
          } else {
            closed = true;
            i += 1;
            break;
          }
        } else {
          field += text[i] === "\r" && text[i + 1] === "\n" ? "\n" : text[i];
          if (text[i] === "\r" && text[i + 1] === "\n") i += 1;
          i += 1;
        }
      }
      if (!closed) return null; // unterminated quote: not spreadsheet TSV
      // After the closing quote only a delimiter may follow; anything
      // else means the quote was literal prose, not TSV quoting.
      const next = text[i];
      if (next !== undefined && next !== "\t" && next !== "\n" && next !== "\r") return null;
      continue;
    }
    if (char === "\t") {
      endField();
      i += 1;
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i += 1;
      i += 1;
      endRow();
    } else {
      field += char;
      i += 1;
    }
  }
  // A trailing newline ends the last row; it does not add an empty one.
  if (field !== "" || row.length > 0) endRow();
  if (rows.length === 0) return null;
  const width = rows[0].length;
  if (width < 2 || rows.some((entry) => entry.length !== width)) return null;
  return rows;
}

/** Table JSON with cell text verbatim (multi-line cells use hard breaks). */
export function tsvToTableContent(rows: string[][]): JSONContent {
  const cell = (value: string, header: boolean): JSONContent => {
    const inline: JSONContent[] = [];
    value.split("\n").forEach((line, index) => {
      if (index > 0) inline.push({ type: "hardBreak" });
      if (line) inline.push({ type: "text", text: line });
    });
    return {
      type: header ? "tableHeader" : "tableCell",
      content: [{ type: "paragraph", ...(inline.length ? { content: inline } : {}) }],
    };
  };
  return {
    type: "table",
    content: rows.map((row, rowIndex) => ({
      type: "tableRow",
      content: row.map((value) => cell(value, rowIndex === 0)),
    })),
  };
}

// ------------------------------------------------------- Markdown signals

export type PasteKind = "block-markdown" | "inline-markdown" | "plain";

const BLOCK_MARKDOWN_PATTERNS: RegExp[] = [
  /^[ \t]{0,3}(```|~~~)/m, // fenced code
  /^#{1,6}[ \t]+\S/m, // heading (#tag has no space, stays plain)
  /^[ \t]{0,3}>[ \t]?\S/m, // blockquote / callout
  /^[ \t]*[-*+][ \t]+\S/m, // bullet / task list item
  /^[ \t]*\d{1,9}[.)][ \t]+\S/m, // ordered list item
  /^[ \t]{0,3}\$\$/m, // block math
  /^\|.*\|[ \t]*\n\|?[ \t:|-]+\|[ \t]*$/m, // table header + separator
  /\n[ \t]{0,3}(---|\*\*\*|___)[ \t]*(\n|$)/, // thematic break / setext
];

function hasInlineMarkdown(text: string): boolean {
  // Wiki links / embeds and Markdown links/images are unambiguous.
  if (/!?\[\[[^\]\n]+\]\]/.test(text)) return true;
  if (/!?\[[^\]\n]+\]\([^)\s]+(?:[ \t]+"[^"]*")?\)/.test(text)) return true;
  if (/<https?:\/\/[^>\s]+>/.test(text)) return true;
  // Paired strong/emphasis with CommonMark-ish flanking: the opener may
  // not be followed by space, the closer may not be preceded by space,
  // so `2 * 3 * 4` and `a * b * c` stay prose.
  if (/\*\*(?=\S)[^*\n]+?(?<=\S)\*\*/.test(text)) return true;
  if (/(?<![A-Za-z0-9_])__(?=\S)[^_\n]+?(?<=\S)__(?![A-Za-z0-9_])/.test(text)) return true;
  if (/(?<![\p{L}\p{N}*])\*(?=\S)[^*\n]+?(?<=\S)\*(?![\p{L}\p{N}*])/u.test(text)) return true;
  // Single-asterisk emphasis glued to Chinese text: 这是*重点*内容.
  if (/[\u3400-\u9fff]\*(?=\S)[^*\n]+?(?<=\S)\*[\u3400-\u9fff]/.test(text)) return true;
  if (/(?<![A-Za-z0-9_])_(?=\S)[^_\n]+?(?<=\S)_(?![A-Za-z0-9_])/.test(text)) return true;
  if (/~~(?=\S)[^~\n]+?(?<=\S)~~/.test(text)) return true;
  if (/==(?=\S)[^=\n]+?(?<=\S)==/.test(text)) return true;
  // Inline code: a paired backtick run with non-empty content.
  if (/`[^`\n]+`/.test(text)) return true;
  // Inline math: strict edges and a math-ish body, so prices
  // (`$5 and $10`, `$5-$10`) do not parse as formulas.
  const math = /\$([^\s$](?:[^$\n]*[^\s$])?)\$(?!\$)/.exec(text);
  if (math && /[A-Za-z\\^_{}]/.test(math[1])) return true;
  return false;
}

/**
 * Classify pasted plain text. Block markers or paired inline delimiters
 * mean Markdown; a lone `*`, `_`, backtick, tilde, or bracket in prose
 * does not.
 */
export function classifyPasteText(text: string): PasteKind {
  if (!text.trim()) return "plain";
  if (BLOCK_MARKDOWN_PATTERNS.some((pattern) => pattern.test(text))) {
    return "block-markdown";
  }
  if (hasInlineMarkdown(text)) return "inline-markdown";
  return "plain";
}

// ------------------------------------------------------------- rich text

const FORMATTING_TAG =
  /<(strong|b|em|i|s|strike|del|mark|code|pre|a\s[^>]*href|ul|ol|li|h[1-6]|blockquote|table|img|hr|sub|sup|u)[\s>]/i;
const BLOCK_TAG = /<(p|div|ul|ol|li|h[1-6]|blockquote|table|pre|hr|section|article)[\s>]/i;

/**
 * True when clipboard HTML carries formatting worth preserving, as
 * opposed to the plain wrapper markup code editors and browsers emit
 * around unformatted text (which must not shadow Markdown detection on
 * the plain-text flavour).
 */
export function htmlHasFormatting(html: string): boolean {
  if (!html.trim()) return false;
  if (FORMATTING_TAG.test(html)) return true;
  // Word / Google Docs express bold/italic/strike/highlight as styles.
  return (
    /font-weight\s*:\s*(bold|[6-9]00)/i.test(html) ||
    /font-style\s*:\s*italic/i.test(html) ||
    /text-decoration[^;"']*line-through/i.test(html) ||
    /background-color\s*:\s*(?!transparent|white|#fff(?:fff)?\b|rgb\(\s*255\s*,\s*255\s*,\s*255)/i.test(
      html,
    )
  );
}

export function htmlHasBlockTags(html: string): boolean {
  return BLOCK_TAG.test(html);
}

const SAFE_URL = /^(https?:|mailto:|#|\/|\.\/|\.\.\/)/i;

/**
 * Normalise rich-text HTML for the schema parser: style-based
 * bold/italic/strike/highlight becomes semantic tags (the schema only
 * reads tags), presentational attributes and unsafe URLs are dropped.
 */
export function transformRichHtml(html: string): string {
  if (typeof DOMParser === "undefined") return html;
  const doc = new DOMParser().parseFromString(html, "text/html");
  const wrap = (element: Element, tag: string) => {
    const wrapper = doc.createElement(tag);
    while (element.firstChild) wrapper.appendChild(element.firstChild);
    element.appendChild(wrapper);
  };
  // Deepest first so nested styled spans wrap inside-out.
  const elements = [...doc.body.querySelectorAll("*")].reverse();
  for (const element of elements) {
    const style = element.getAttribute("style") ?? "";
    if (/font-weight\s*:\s*(bold|[6-9]00)/i.test(style)) wrap(element, "strong");
    if (/font-style\s*:\s*italic/i.test(style)) wrap(element, "em");
    if (/text-decoration[^;"']*line-through/i.test(style)) wrap(element, "s");
    if (
      /background-color\s*:\s*(?!transparent|white|#fff(?:fff)?\b|rgb\(\s*255\s*,\s*255\s*,\s*255)/i.test(
        style,
      )
    ) {
      wrap(element, "mark");
    }
    for (const attr of [...element.attributes]) {
      const keep =
        attr.name === "href" ||
        attr.name === "src" ||
        attr.name === "alt" ||
        attr.name === "title" ||
        attr.name === "colspan" ||
        attr.name === "rowspan" ||
        attr.name.startsWith("data-");
      if (!keep) element.removeAttribute(attr.name);
    }
    for (const attrName of ["href", "src"]) {
      const value = element.getAttribute(attrName);
      if (value !== null && !SAFE_URL.test(value.trim())) {
        element.removeAttribute(attrName);
      }
    }
  }
  return doc.body.innerHTML;
}

// ------------------------------------------------------------ insertion

type PasteContext = "plain" | "cell" | "normal";

function pasteContext(editor: Editor): PasteContext {
  const { selection } = editor.state;
  // A cell rectangle's $from sits before a cell, not inside one, so
  // the ancestor walk below would call it "normal" and a TSV paste
  // would insert a nested table over the selection.
  if (cellSelectionInfo(editor.state)) return "cell";
  const nodeName =
    "node" in selection
      ? (selection as { node?: { type: { name: string } } }).node?.type.name
      : undefined;
  if (nodeName === "blockMath" || nodeName === "inlineMath" || nodeName === "codeBlock") {
    return "plain";
  }
  const { $from } = selection;
  let inCell = false;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const name = $from.node(depth).type.name;
    if (name === "codeBlock" || name === "blockMath") return "plain";
    if (name === "tableCell" || name === "tableHeader") inCell = true;
  }
  if ($from.marks().some((mark) => mark.type.name === "code")) return "plain";
  // Caret inside an inline-code span (code-marked text on both sides),
  // or a selection covering code-marked text: literal paste.
  const after = $from.nodeAfter;
  if (
    $from.nodeBefore?.marks.some((mark) => mark.type.name === "code") &&
    after?.marks.some((mark) => mark.type.name === "code")
  ) {
    return "plain";
  }
  if (!selection.empty) {
    let hasCodeText = false;
    editor.state.doc.nodesBetween(selection.from, selection.to, (node) => {
      if (node.isText && node.marks.some((mark) => mark.type.name === "code")) {
        hasCodeText = true;
        return false;
      }
      return !hasCodeText;
    });
    if (hasCodeText) return "plain";
  }
  const before = $from.nodeBefore;
  if (selection.empty && before?.marks.some((mark) => mark.type.name === "code")) {
    // Caret at the edge of an inline-code span: pasting code text there
    // is literal, but only when the caret is inside the span's text —
    // nodeBefore alone cannot tell; the stored marks can.
    if (editor.state.storedMarks?.some((mark) => mark.type.name === "code")) return "plain";
  }
  return inCell ? "cell" : "normal";
}

const INLINE_TYPES = new Set(["text", "hardBreak", "wikiLink", "wikiEmbed", "image", "inlineMath"]);

/** Flatten parsed content to inline nodes (blocks join with hard breaks). */
export function flattenToInline(content: JSONContent[]): JSONContent[] {
  const out: JSONContent[] = [];
  const pushBreak = () => {
    if (out.length && out[out.length - 1].type !== "hardBreak") {
      out.push({ type: "hardBreak" });
    }
  };
  const walk = (node: JSONContent) => {
    if (INLINE_TYPES.has(node.type ?? "")) {
      out.push(node);
      return;
    }
    if (node.type === "tableRow") {
      (node.content ?? []).forEach((cellNode, index) => {
        if (index > 0) out.push({ type: "text", text: " " });
        walk(cellNode);
      });
      pushBreak();
      return;
    }
    const children = node.content ?? [];
    children.forEach((child, index) => {
      if (index > 0 && !INLINE_TYPES.has(child.type ?? "")) pushBreak();
      walk(child);
    });
    if (!INLINE_TYPES.has(node.type ?? "") && node.type !== "paragraph") pushBreak();
  };
  content.forEach((node, index) => {
    if (index > 0) pushBreak();
    walk(node);
  });
  while (out.length && out[out.length - 1].type === "hardBreak") out.pop();
  return out;
}

function plainTextContent(text: string): JSONContent[] {
  // Paragraphs split on blank lines, lines join with hard breaks — the
  // same shape ProseMirror's own plain-text paste produces.
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .map((paragraph) => {
      const inline: JSONContent[] = [];
      paragraph.split("\n").forEach((line, index) => {
        if (index > 0) inline.push({ type: "hardBreak" });
        if (line) inline.push({ type: "text", text: line });
      });
      return { type: "paragraph", ...(inline.length ? { content: inline } : {}) };
    });
}

function insertInline(editor: Editor, inline: JSONContent[]): boolean {
  if (!inline.length) return false;
  return editor.chain().focus().insertContent(inline).run();
}

function parseMarkdownDoc(editor: Editor, text: string): JSONContent[] {
  const doc = editor.markdown?.parse(text);
  return doc?.content ?? [];
}

function insertHtml(editor: Editor, html: string, inlineOnly: boolean): boolean {
  const container = document.createElement("div");
  container.innerHTML = transformRichHtml(html);
  const slice = PmDomParser.fromSchema(editor.schema).parseSlice(container, {
    preserveWhitespace: false,
  });
  const content = (slice.content.toJSON() ?? []) as JSONContent[];
  if (!content.length) return false;
  if (inlineOnly || !htmlHasBlockTags(html)) {
    return insertInline(editor, flattenToInline(content));
  }
  return editor.chain().focus().insertContent(content).run();
}

/**
 * The href when the clipboard text is exactly one URL, else null.
 * `www.` hosts gain an `https://` scheme and an angle-bracketed
 * autolink unwraps; only http/https/mailto count, so a pasted
 * `javascript:` or a sentence containing a URL never links a selection.
 */
export function singlePastedUrl(text: string): string | null {
  let candidate = text.trim();
  if (candidate.startsWith("<") && candidate.endsWith(">")) {
    candidate = candidate.slice(1, -1).trim();
  }
  if (!candidate || /\s/.test(candidate)) return null;
  if (/^www\./i.test(candidate)) candidate = `https://${candidate}`;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }
  if (url.protocol === "mailto:") return url.pathname.includes("@") ? candidate : null;
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  return url.hostname.includes(".") || url.hostname === "localhost" ? candidate : null;
}

/**
 * Paste-a-URL-over-selection: keep the selected text, give it the link
 * mark. Only a plain-text selection inside one text block links —
 * atoms, cross-block ranges and code contexts keep the ordinary paste
 * paths. Returns false when this paste is not a link-the-selection.
 */
function linkSelectionWithUrl(editor: Editor, text: string): boolean {
  const href = singlePastedUrl(text);
  if (!href) return false;
  const { selection } = editor.state;
  if (!(selection instanceof TextSelection) || selection.empty) return false;
  const { from, to, $from, $to } = selection;
  if (!$from.sameParent($to) || !$from.parent.isTextblock) return false;
  let linkable = true;
  editor.state.doc.nodesBetween(from, to, (node) => {
    if (node.isInline && !node.isText && node.type.name !== "hardBreak") linkable = false;
    return linkable;
  });
  const link = editor.schema.marks.link;
  if (!linkable || !link) return false;
  // addMark replaces any existing link mark on the range; the
  // selection itself is untouched, so the linked text stays selected.
  const tr = editor.state.tr.addMark(from, to, link.create({ href }));
  editor.view.dispatch(tr.scrollIntoView());
  editor.view.focus();
  return true;
}

/**
 * Insert pasted content honouring the drop context. Returns false only
 * for ordinary plain text in a normal context, where the caller should
 * let ProseMirror's default paste run (handlePaste) — menu paste passes
 * `fromMenu` to force insertion because there is no default to fall
 * back to.
 */
export function insertPaste(
  editor: Editor,
  text: string,
  html?: string,
  options?: { fromMenu?: boolean },
): boolean {
  const context = pasteContext(editor);
  if (context === "plain") {
    if (!text) return false;
    const { from, to } = editor.state.selection;
    const tr = editor.state.tr.insertText(text.replace(/\r\n?/g, "\n"), from, to);
    editor.view.dispatch(tr.scrollIntoView());
    editor.view.focus();
    return true;
  }

  // Before TSV/HTML/Markdown handling (a copied link's HTML flavour
  // must not shadow it), after the plain/code context above. A
  // collapsed caret falls through to the existing paste behaviour.
  if (linkSelectionWithUrl(editor, text)) return true;

  const tsv = parseTsv(text);
  if (context === "cell") {
    // TSV distributes over the grid (anchor = selection top-left or
    // caret cell; tile to fill a larger selection, expand the table
    // rather than clip — see ./elements/table/model). It wins over the HTML
    // flavour: spreadsheet copies carry both, and the grid shape is
    // the point. Spanned tables refuse and fall through to inline.
    if (tsv && pasteTsvIntoTable(editor, tsv)) return true;
    if (cellSelectionInfo(editor.state) && text) {
      // A rectangle paste of plain text: lines are a single TSV
      // column (how a one-column rectangle copies), and a single
      // value tiles over the whole rectangle.
      const rows = text
        .replace(/\r\n?/g, "\n")
        .replace(/\n$/, "")
        .split("\n")
        .map((line) => [line]);
      if (pasteTsvIntoTable(editor, rows)) return true;
    }
    if (html && htmlHasFormatting(html)) return insertHtml(editor, html, true);
    if (tsv) {
      const lines = tsv.map((row) => row.join(" "));
      return insertInline(editor, flattenToInline(plainTextContent(lines.join("\n"))));
    }
    if (classifyPasteText(text) !== "plain") {
      return insertInline(editor, flattenToInline(parseMarkdownDoc(editor, text)));
    }
    return insertInline(editor, flattenToInline(plainTextContent(text)));
  }

  if (
    tsv &&
    !(
      html &&
      /<table[\s>]/i.test(html) &&
      htmlHasFormatting(html) &&
      /<(strong|em|a\s)/i.test(html)
    )
  ) {
    return editor.chain().focus().insertContent(tsvToTableContent(tsv)).run();
  }
  if (html && htmlHasFormatting(html)) {
    if (insertHtml(editor, html, false)) return true;
  }
  const kind = classifyPasteText(text);
  if (kind === "block-markdown") {
    return editor.chain().focus().insertContent(text, { contentType: "markdown" }).run();
  }
  if (kind === "inline-markdown") {
    const blocks = parseMarkdownDoc(editor, text);
    if (blocks.length === 1 && (blocks[0].type === "paragraph" || blocks[0].type === "heading")) {
      return insertInline(editor, blocks[0].content ?? []);
    }
    if (blocks.length) return editor.chain().focus().insertContent(blocks).run();
  }
  if (options?.fromMenu) {
    if (!text) return false;
    return editor.chain().focus().insertContent(plainTextContent(text)).run();
  }
  return false;
}
