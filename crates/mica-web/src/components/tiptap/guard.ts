// Corruption guard for the Tiptap editor.
//
// ADR 0019 / docs/design/tiptap-migration.md §4.2-4.3: frontmatter must never
// enter the editor (it would be destroyed), and bodies containing constructs
// that @tiptap/markdown corrupts (footnotes, raw HTML, <details>, <u>,
// emphasis-wrapped atoms, single-tilde subscripts, unsupported image
// sizing, foldable callouts, reference links, entities, wikilinks inside
// links, abbreviation definitions, XML markup, autolinks, ordered task
// items, malformed frontmatter, ...) are guarded into full-source mode
// until the user explicitly opts in. The save path itself is unchanged:
// EditorView PATCHes only the body and the core write transaction
// reattaches frontmatter verbatim (CAS via expected_hash).
//
// Frontmatter splitting lives in @/lib/markdown, mirroring the core
// parser; it is re-exported here for the editor's existing imports.

import { splitFrontmatter } from "@/lib/markdown";

export { joinFrontmatter, splitFrontmatter } from "@/lib/markdown";
export type { FrontmatterFormat, FrontmatterSplit } from "@/lib/markdown";

export type GuardHit = { id: string; zh: string; en: string };

type GuardRule = GuardHit & {
  pattern?: RegExp;
  test?: (text: string) => boolean;
  /** Scan the code-stripped text before math/URLs are blanked out. */
  raw?: boolean;
};

// An inline atom that cannot carry marks: wikilink/embed, image, math.
const ATOM = String.raw`(?:!?\[\[[^\]\n]+\]\]|!\[[^\]\n]*\]\([^)\n]*\)|\$[^\s$\n][^$\n]*\$)`;

const GUARD_RULES: GuardRule[] = [
  {
    id: "footnote",
    zh: "脚注",
    en: "footnotes",
    pattern: /\[\^[^\]\s]+\]/,
  },
  {
    id: "details",
    zh: "<details> 折叠块",
    en: "<details> blocks",
    pattern: /<\/?details[\s>]/i,
  },
  {
    id: "underline",
    zh: "<u> 下划线",
    en: "<u> underline",
    pattern: /<\/?u[\s>]/i,
  },
  {
    // Emphasis/highlight/strike wrappers around an atom are dropped by
    // the serializer because atoms cannot carry marks: **[[Note]]**,
    // ==[[Note]]==, ~~[[Note]]~~, **![a](x.png)**, **$x^2$**, and the
    // same with text inside the wrapper (**bold [[Note]] end** loses
    // the bold on the wikilink). Flanking lookarounds keep separate
    // spans (**bold** [[Note]] **end**) from matching.
    id: "bold-wikilink",
    zh: "强调包裹的双链/图片/公式",
    en: "emphasis-wrapped wikilinks/images/math",
    raw: true,
    pattern: new RegExp(
      String.raw`(?:\*\*\*|___|\*\*|__|~~|==|\*|_)` + ATOM + String.raw`(?:\*\*\*|___|\*\*|__|~~|==|\*|_)` +
        String.raw`|\*\*(?=\S)[^*\n]*?` + ATOM + String.raw`[^*\n]*?(?<=\S)\*\*` +
        String.raw`|__(?=\S)[^_\n]*?` + ATOM + String.raw`[^_\n]*?(?<=\S)__` +
        String.raw`|~~(?=\S)[^~\n]*?` + ATOM + String.raw`[^~\n]*?(?<=\S)~~` +
        String.raw`|==(?=\S)[^=\n]*?` + ATOM + String.raw`[^=\n]*?(?<=\S)==`,
    ),
  },
  {
    // Plain `=400x` width (2-4 digits) round-trips via the image
    // tokenizer; every other size form would be dropped/corrupted.
    id: "image-size-suffix",
    zh: "图片尺寸后缀（=400x300 / =x300 等）",
    en: "unsupported image sizing (=400x300, =x300)",
    raw: true,
    pattern: /!\[[^\]]*\]\([^)]*=(?:\d+x\d+|x\d+|\d{1}x|\d{5,}x)(?:\s+"[^"]*")?\s*\)/,
  },
  {
    id: "single-tilde",
    zh: "单波浪下标 ~x~",
    en: "single-tilde subscripts",
    // Also the attached form H~2~O (serializer rewrites it to ~~2~~);
    // ~~strike~~ itself must not match. URLs and math are blanked out
    // before this runs, so ~user in a URL does not hit.
    pattern: /(?<!~)~[^~\s][^~\n]*?~(?![~])/,
  },
  {
    id: "foldable-callout",
    zh: "可折叠 Callout",
    en: "foldable callouts",
    pattern: /^>[ \t]?\[![A-Za-z][\w-]*\][+-]/m,
  },
  {
    // Heading links are unsupported; left as literal text they would be
    // escaped by the serializer, so notes carrying one stay in source.
    id: "heading-wikilink",
    zh: "标题双链 [[笔记#…]]",
    en: "heading wikilinks",
    pattern: /!?\[\[[^\]\n]*#[^\]\n]*\]\]/,
  },
  {
    id: "inline-footnote",
    zh: "行内脚注 ^[…]",
    en: "inline footnotes",
    pattern: /\^\[[^\]\n]+\]/,
  },
  {
    // Reference definitions are dropped / inlined by the serializer;
    // an unused definition disappears entirely.
    id: "reference-link",
    zh: "引用式链接",
    en: "reference-style links",
    raw: true,
    pattern: /^ {0,3}\[(?!\^)[^\]\n]+\]:[ \t]*\S/m,
  },
  {
    id: "image-in-link",
    zh: "图片链接 [![…](…)](…)",
    en: "images inside links",
    pattern: /\[![^\]]*\]\([^)]*\)\]\([^)]*\)/,
  },
  {
    // A wikilink/embed inside Markdown link text, or a wikilink
    // immediately followed by a link destination, is torn apart by
    // the inline tokenizer: [see [[Note]]](url), [![[img]]](url),
    // [[Note]](url).
    id: "link-wikilink",
    zh: "链接内双链",
    en: "wikilinks inside links",
    raw: true,
    test: hasLinkWikilink,
  },
  {
    // Abbreviation definitions *[HTML]: … are escaped into literal
    // text by the serializer.
    id: "abbreviation-def",
    zh: "缩略语定义 *[HTML]:",
    en: "abbreviation definitions",
    pattern: /^ {0,3}\*\[[^\]\n]+\]:/m,
  },
  {
    // Processing instructions, DOCTYPE and CDATA are escaped into
    // literal text by the serializer.
    id: "xml-markup",
    zh: "XML 声明/DOCTYPE/CDATA",
    en: "XML declarations, DOCTYPE or CDATA",
    pattern: /<\?[\s\S]*?\?>|<!DOCTYPE|<!\[CDATA\[/i,
  },
  {
    // Angle autolinks <https://…> / <mail@x> do not survive the
    // inline tokenizer (the <> are escaped / linkified wrongly).
    id: "autolink",
    zh: "尖括号自动链接 <https://…>",
    en: "angle-bracket autolinks",
    raw: true,
    pattern: /(?<!\]\()<(?:https?:\/\/|mailto:)[^>\s]+>|(?<!\]\()<[\w.+-]+@[\w-]+(?:\.[\w-]+)+>/,
  },
  {
    // Ordered task items are not recognised as tasks at all; the
    // checkbox is escaped into literal text.
    id: "ordered-task",
    zh: "有序任务项 1. [ ]",
    en: "ordered task items",
    pattern: /^[ \t]*\d+[.)][ \t]+\[[ xX]\](?:[ \t]|$)/m,
  },
  {
    // A bare ordered marker with no trailing space (`2.` alone) is
    // absorbed into the previous item's text by the list tokenizer.
    id: "empty-ordered-item",
    zh: "空有序列表项（2. 独占一行）",
    en: "empty ordered list items",
    pattern: /^[ \t]*\d+[.)]$/m,
  },
  {
    // &copy; / &#169; / &nbsp; are decoded or double-escaped on save.
    // The five XML entities round-trip and stay exempt.
    id: "html-entity",
    zh: "HTML 实体",
    en: "HTML entities",
    pattern: /&(?!(?:amp|lt|gt|quot|apos);)(?:#[0-9]+|#x[0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]+);/,
  },
  {
    id: "latex-delimiters",
    zh: "\\(…\\) 公式定界符",
    en: "\\(…\\) math delimiters",
    pattern: /\\\([^\n]*?\\\)/,
  },
  {
    // Any other raw HTML tag. <br> is exempt: MicaHardBreak round-trips it.
    id: "raw-html",
    zh: "原始 HTML",
    en: "raw HTML",
    pattern:
      /<\/?(?!br\s*\/?>)([a-zA-Z][a-zA-Z0-9-]*)(\s[^<>]*)?\/?>/,
  },
  {
    id: "html-comment",
    zh: "HTML 注释",
    en: "HTML comments",
    pattern: /<!--/,
  },
];

/** True when a `](…)` link's text contains a wikilink/embed. */
function hasLinkWikilink(text: string): boolean {
  if (/\[\[[^\]\n]+\]\]\([^)\n]*\)/.test(text)) return true;
  let index = text.indexOf("](");
  while (index !== -1) {
    // Scan backwards for the matching `[`, honouring nesting.
    let depth = 0;
    for (let i = index; i >= 0; i -= 1) {
      if (text[i] === "]") depth += 1;
      else if (text[i] === "[") {
        depth -= 1;
        if (depth === 0) {
          const inner = text.slice(i + 1, index);
          if (/!?\[\[[^\]\n]+\]\]/.test(inner)) return true;
          break;
        }
      } else if (text[i] === "\n" && text[i - 1] === "\n") break;
    }
    index = text.indexOf("](", index + 2);
  }
  return false;
}

/**
 * Blank out fenced code blocks and inline code spans so examples inside
 * code don't guard. Inline spans are matched by backtick-run length and
 * may not cross a blank line: a stray backtick in one paragraph must
 * not swallow guarded constructs in later paragraphs (the previous
 * regex paired it with the next backtick anywhere in the document).
 * Newlines are preserved so line-anchored rules keep working.
 */
function stripCode(body: string): string {
  const lines = body.split("\n");
  let fence: { char: string; length: number } | null = null;
  const kept = lines.map((line) => {
    if (fence) {
      const close = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (close && close[1][0] === fence.char && close[1].length >= fence.length) {
        fence = null;
      }
      return "";
    }
    const open = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(line);
    // A backtick fence's info string cannot contain backticks.
    if (open && !(open[1][0] === "`" && open[2].includes("`"))) {
      fence = { char: open[1][0], length: open[1].length };
      return "";
    }
    return line;
  });
  return stripInlineCode(kept.join("\n"));
}

function stripInlineCode(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\" && text[i + 1] === "`") {
      out += "\\`";
      i += 2;
      continue;
    }
    if (ch !== "`") {
      out += ch;
      i += 1;
      continue;
    }
    let runEnd = i;
    while (text[runEnd] === "`") runEnd += 1;
    const runLength = runEnd - i;
    // Find a closing run of exactly the same length before a blank line.
    let closeStart = -1;
    let closeEnd = -1;
    let j = runEnd;
    while (j < text.length) {
      if (text[j] === "\n" && /^[ \t]*\n/.test(text.slice(j + 1))) break;
      if (text[j] === "`") {
        let end = j;
        while (text[end] === "`") end += 1;
        if (end - j === runLength) {
          closeStart = j;
          closeEnd = end;
          break;
        }
        j = end;
        continue;
      }
      j += 1;
    }
    if (closeStart === -1) {
      out += text.slice(i, runEnd); // stray backticks stay visible
      i = runEnd;
    } else {
      out += text.slice(i, closeEnd).replace(/[^\n]/g, " ");
      i = closeEnd;
    }
  }
  return out;
}

/**
 * Blank out math spans, link/image destinations and bare URLs so their
 * contents (`<b>` inside $a <b> c$, ~user in a URL) don't false-positive
 * the HTML/tilde rules. The math pattern mirrors the inline-math
 * tokenizer, so prices ($5 and $10) are not treated as math.
 */
function stripMathAndUrls(text: string): string {
  const blank = (match: string) => match.replace(/[^\n]/g, " ");
  return text
    .replace(/\$\$[\s\S]*?\$\$/g, blank)
    .replace(/\$[^\s$](?:[^$\n]*[^\s$])?\$(?!\$)/g, blank)
    .replace(/\]\([^)\n]*\)/g, (match) => `](${blank(match.slice(2, -1))})`)
    .replace(/https?:\/\/[^\s<>\])}]+/g, blank);
}

export function scanGuard(body: string): GuardHit[] {
  const codeStripped = stripCode(body);
  const text = stripMathAndUrls(codeStripped);
  const hits: GuardHit[] = [];
  // A frontmatter-shaped block at the top of the body means the core
  // rejected it as frontmatter (or it was never stripped): Tiptap would
  // mangle it into a thematic break / setext heading.
  if (splitFrontmatter(body).malformed) {
    hits.push({
      id: "invalid-frontmatter",
      zh: "无法解析的 Frontmatter",
      en: "unparseable frontmatter",
    });
  }
  for (const rule of GUARD_RULES) {
    let haystack = rule.raw ? codeStripped : text;
    // <details>/<u> have their own ids; don't double-report as raw HTML.
    if (rule.id === "raw-html") {
      haystack = haystack.replace(/<\/?(details|u)[\s>][^<>]*>/gi, "");
    }
    const hit = rule.test ? rule.test(haystack) : rule.pattern?.test(haystack);
    if (hit) hits.push({ id: rule.id, zh: rule.zh, en: rule.en });
  }
  return hits;
}

/**
 * Body + guard hits for a note, using the backend-reported frontmatter
 * format so the split matches the core's body_offset exactly. A
 * malformed/mismatched frontmatter block forces source mode even when
 * the body itself scans clean.
 */
export function noteBodyAndGuard(
  content: string,
  frontmatterFormat?: string | null,
): { body: string; hits: GuardHit[] } {
  const split = splitFrontmatter(content, frontmatterFormat);
  const hits = scanGuard(split.body);
  if (split.malformed && !hits.some((hit) => hit.id === "invalid-frontmatter")) {
    hits.unshift({
      id: "invalid-frontmatter",
      zh: "无法解析的 Frontmatter",
      en: "unparseable frontmatter",
    });
  }
  return { body: split.body, hits };
}
