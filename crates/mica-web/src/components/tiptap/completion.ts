// Completion trigger logic shared by the block editor (@tiptap/suggestion),
// the source-mode textarea, and the #tag decoration.
//
// Chinese-first context rules: CJK text has no word spaces, so a trigger
// glued to a Chinese character (`见[[笔记`, `中文#标签`) must fire exactly
// like one after a space. The stock suggestion matcher only allows a
// space prefix, which made completion unusable in Chinese prose; the
// matchers here replace it. ASCII word characters still block a `#`
// trigger (`C#`, `example.com#frag` are not tags), and `!` before `[[`
// belongs to the embed trigger, not the wiki trigger.

export type CompletionTrigger = "[[" | "![[" | "#";

/** Han / Hiragana / Katakana / Hangul — scripts written without spaces. */
export function isCjkChar(char: string | null | undefined): boolean {
  if (!char) return false;
  const code = char.codePointAt(0) ?? 0;
  return (
    (code >= 0x4e00 && code <= 0x9fff) || // Han
    (code >= 0x3400 && code <= 0x4dbf) || // Han extension A
    (code >= 0xf900 && code <= 0xfaff) || // Han compatibility
    (code >= 0x3040 && code <= 0x30ff) || // Hiragana + Katakana
    (code >= 0xac00 && code <= 0xd7af) // Hangul syllables
  );
}

const CJK_PUNCTUATION = new Set([..."，。、；：？！·…—「」『』《》〈〉“”‘’（）"]);

/**
 * May a trigger start right after `prev` (null = start of the text run)?
 * Wiki/embed triggers are explicit two-character sequences, so almost any
 * prefix is intentional; `#` is stricter because it also appears inside
 * words and URLs.
 */
export function completionPrefixAllowed(prev: string | null, trigger: CompletionTrigger): boolean {
  if (prev === null) return true;
  if (trigger === "[[") return prev !== "!" && prev !== "[" && prev !== "\\";
  if (trigger === "![[") return prev !== "[" && prev !== "!" && prev !== "\\";
  // Tag: start, whitespace, CJK text/punctuation, or ASCII punctuation
  // other than the URL/path characters `/`, `:` and another `#`.
  if (/\s/.test(prev)) return true;
  if (isCjkChar(prev) || CJK_PUNCTUATION.has(prev)) return true;
  if (/[A-Za-z0-9_]/.test(prev)) return false;
  return prev !== "/" && prev !== ":" && prev !== "#" && prev !== "\\" && prev !== "&";
}

export type CompletionMatch = {
  /** Index of the trigger within the scanned text. */
  start: number;
  /** Text after the trigger, up to the cursor. */
  query: string;
  text: string;
};

/**
 * Match a completion trigger ending at the cursor. `textBefore` is the
 * text run before the cursor (one ProseMirror text node, or the source
 * textarea content before the caret).
 */
export function matchCompletion(
  textBefore: string,
  trigger: CompletionTrigger,
): CompletionMatch | null {
  if (trigger === "#") {
    // The `#` must be the last one on the line and everything after it
    // must be tag characters, so `中文#标签` matches but `# 标题`,
    // `a#b` and a closed `#tag 后文` do not.
    const hash = textBefore.lastIndexOf("#");
    if (hash === -1) return null;
    const query = textBefore.slice(hash + 1);
    if (!/^[\p{L}\p{N}_/-]*$/u.test(query)) return null;
    const prev = hash === 0 ? null : textBefore[hash - 1];
    if (!completionPrefixAllowed(prev, "#")) return null;
    return { start: hash, query, text: textBefore.slice(hash) };
  }
  const start = textBefore.lastIndexOf(trigger);
  if (start === -1) return null;
  const query = textBefore.slice(start + trigger.length);
  // A closed link, a newline, or alias typing (`[[Note|…`) ends the
  // completion; so does a nested trigger start.
  if (/[\]\n|]/.test(query) || query.includes("[[")) return null;
  const prev = start === 0 ? null : textBefore[start - 1];
  if (!completionPrefixAllowed(prev, trigger)) return null;
  return { start, query, text: textBefore.slice(start) };
}

export type TagRange = { start: number; end: number; tag: string };

/**
 * Inline `#tag` ranges in a text run, with the same CJK-aware boundary
 * as completion (mirrored in mica-core's inline scanner so decorated
 * tags are also indexed tags).
 */
export function findTags(text: string): TagRange[] {
  const ranges: TagRange[] = [];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== "#") continue;
    const prev = i === 0 ? null : text[i - 1];
    if (!completionPrefixAllowed(prev, "#")) continue;
    let end = i + 1;
    while (end < text.length && /[\p{L}\p{N}_/-]/u.test(text[end])) end += 1;
    // Trailing separators are prose punctuation, not part of the tag.
    while (end > i + 1 && (text[end - 1] === "/" || text[end - 1] === "-")) end -= 1;
    const tag = text.slice(i + 1, end);
    if (!tag || !/^[\p{L}\p{N}_]/u.test(tag) || /^\d+$/.test(tag)) continue;
    ranges.push({ start: i, end, tag });
    i = end - 1;
  }
  return ranges;
}

/**
 * Whether inserting a completion should append a trailing space.
 *
 * A wiki link/embed is a self-delimiting atom: in Chinese context (or
 * before existing text/punctuation) a space is just noise, while after
 * an English word at the end of the text it keeps the sentence flowing.
 * A tag is plain text, so it still needs a delimiter before following
 * word characters — otherwise the next Chinese characters typed would
 * be swallowed into the tag body.
 */
export function completionTrailingSpace(options: {
  kind: "wiki" | "embed" | "tag";
  /** Text in the same block before the trigger. */
  beforeText: string;
  /** Character right after the completed range, if any. */
  afterChar: string | null;
}): boolean {
  const { kind, beforeText, afterChar } = options;
  if (afterChar !== null && /\s/.test(afterChar)) return false;
  if (kind === "tag") {
    if (afterChar === null) return true;
    return /[\p{L}\p{N}_]/u.test(afterChar);
  }
  if (afterChar !== null) return false;
  const lastWordChar = beforeText.replace(/\s+$/, "").slice(-1);
  if (!lastWordChar) return false;
  if (isCjkChar(lastWordChar) || CJK_PUNCTUATION.has(lastWordChar)) return false;
  return /[A-Za-z0-9]/.test(lastWordChar);
}

// ------------------------------------------------------- source-mode scan

export type SourceCompletion = {
  start: number;
  end: number;
  query: string;
  embed: boolean;
  tagMode: boolean;
};

/**
 * Completion at the caret in Markdown source. Triggers inside fenced
 * code, inline code, and math (block or inline) are literal text and
 * must not fire; `#tag` in a heading line is a heading marker, while
 * `[[wiki]]` in a heading is a real link and does fire. Chinese text
 * glued to the trigger fires via matchCompletion.
 */
export function sourceCompletionAt(text: string, cursor: number): SourceCompletion | null {
  const before = text.slice(0, cursor);
  const lines = before.split("\n");
  const currentLine = lines[lines.length - 1];

  // Fenced code / block math state from the lines above the caret line.
  let fence: { char: string; length: number } | null = null;
  let inBlockMath = false;
  for (const line of lines.slice(0, -1)) {
    const fenceMatch = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (
        fenceMatch &&
        fenceMatch[1][0] === fence.char &&
        fenceMatch[1].length >= fence.length &&
        /^[ \t]*$/.test(line.slice(fenceMatch[0].length))
      ) {
        fence = null;
      }
      continue;
    }
    if (
      fenceMatch &&
      !(fenceMatch[1][0] === "`" && line.slice(fenceMatch[0].length).includes("`"))
    ) {
      fence = { char: fenceMatch[1][0], length: fenceMatch[1].length };
      continue;
    }
    if (/^[ \t]{0,3}\$\$/.test(line) && (line.match(/\$\$/g) ?? []).length % 2 === 1) {
      inBlockMath = !inBlockMath;
    }
  }
  if (fence || inBlockMath) return null;
  // The caret line itself opens a fence / unclosed block math: literal.
  if (/^[ \t]{0,3}(`{3,}|~{3,})/.test(currentLine)) return null;
  if (/^[ \t]{0,3}\$\$/.test(currentLine) && (currentLine.match(/\$\$/g) ?? []).length % 2 === 1) {
    return null;
  }

  // Inline code / inline math spans on the caret line, up to the caret.
  // A trigger that started inside a span stays literal even if the span
  // has since closed before the caret (`[[x` in backticks).
  const literalSpans: { start: number; end: number }[] = [];
  let codeRun = 0;
  let codeStart = -1;
  let inMath = false;
  let mathStart = -1;
  for (let i = 0; i < currentLine.length; i += 1) {
    const char = currentLine[i];
    if (char === "\\") {
      i += 1;
      continue;
    }
    if (char === "`") {
      let runEnd = i;
      while (currentLine[runEnd] === "`") runEnd += 1;
      const run = runEnd - i;
      if (codeRun === 0) {
        codeRun = run;
        codeStart = i;
      } else if (run === codeRun) {
        literalSpans.push({ start: codeStart, end: runEnd });
        codeRun = 0;
        codeStart = -1;
      }
      i = runEnd - 1;
      continue;
    }
    if (codeRun === 0 && char === "$" && currentLine[i + 1] !== "$") {
      // A `$` glued to a following space or end-of-line is a price, not
      // a math opener; `$$` was handled as block math above.
      const next = currentLine[i + 1];
      if (inMath) {
        literalSpans.push({ start: mathStart, end: i + 1 });
        inMath = false;
        mathStart = -1;
      } else if (
        next !== undefined &&
        !/\s/.test(next) &&
        // `$5`, `$5.00` followed by space/CJK/end is a price, not math.
        !/^\$\d[\d,.]*(?:\s|$|[\u3400-\u9fff])/.test(currentLine.slice(i))
      ) {
        inMath = true;
        mathStart = i;
      }
    }
  }
  if (codeRun !== 0 || inMath) return null;
  const lineStart = before.length - currentLine.length;
  const inLiteralSpan = (matchStart: number) => {
    const offset = matchStart - lineStart;
    return literalSpans.some((span) => offset >= span.start && offset < span.end);
  };

  const embed = matchCompletion(before, "![[");
  if (embed && !inLiteralSpan(embed.start)) {
    return { start: embed.start, end: cursor, query: embed.query, embed: true, tagMode: false };
  }
  const wiki = matchCompletion(before, "[[");
  if (wiki && !inLiteralSpan(wiki.start)) {
    return { start: wiki.start, end: cursor, query: wiki.query, embed: false, tagMode: false };
  }
  if (/^#{1,6}\s/.test(currentLine)) return null; // heading marker, not a tag
  const tag = matchCompletion(before, "#");
  if (tag && !inLiteralSpan(tag.start)) {
    return { start: tag.start, end: cursor, query: tag.query, embed: false, tagMode: true };
  }
  return null;
}

/**
 * Whether a completion menu may show for this transaction. Only
 * typing (a document change) opens it, or a caret move that stays
 * inside the already-open menu's range. Merely placing the caret
 * inside an existing `#tag` / `[[text` / `/word` by clicking or
 * arrowing must not pop the menu: the next Enter would accept a
 * suggestion instead of splitting the paragraph, and the popover
 * covering the click point swallows the mouseup, eating the click
 * itself. Editing the tag text reopens it on the first keystroke.
 */
export function completionShouldShow(options: {
  docChanged: boolean;
  rangeFrom: number;
  /** Range start of the currently open menu, if any. */
  activeRangeFrom: number | null;
}): boolean {
  if (options.docChanged) return true;
  return options.activeRangeFrom !== null && options.activeRangeFrom === options.rangeFrom;
}
