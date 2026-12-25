// Frontmatter split/reattach and the corruption guard for the Tiptap editor.
//
// ADR 0019 / docs/design/tiptap-migration.md §4.2-4.3: frontmatter must never
// enter the editor (it would be destroyed), and bodies containing constructs
// that @tiptap/markdown corrupts (footnotes, raw HTML, <details>, <u>,
// emphasis-wrapped wikilinks, single-tilde subscripts, unsupported
// image sizing (`=400x300`, `=x300`; plain `=400x` width round-trips),
// foldable callouts, reference links, entities, ...)
// are guarded into full-source mode until the user explicitly opts in.
// The save path itself is unchanged: EditorView PATCHes only the body and
// the core write transaction reattaches frontmatter verbatim (CAS via
// expected_hash). splitFrontmatter/joinFrontmatter make that contract
// explicit and testable on the client.

export type FrontmatterSplit = {
  /** Verbatim frontmatter block including delimiters and trailing newline. */
  prefix: string;
  body: string;
  format: "yaml" | "toml" | "json" | null;
};

export function splitFrontmatter(content: string): FrontmatterSplit {
  const yaml = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/.exec(content);
  if (yaml) return { prefix: yaml[0], body: content.slice(yaml[0].length), format: "yaml" };
  const toml = /^\+\+\+[ \t]*\r?\n[\s\S]*?\r?\n\+\+\+[ \t]*(\r?\n|$)/.exec(content);
  if (toml) return { prefix: toml[0], body: content.slice(toml[0].length), format: "toml" };
  if (content.startsWith("{")) {
    // JSON frontmatter: a leading object followed by a blank line. Brace
    // counting keeps nested objects intact; a body starting with a lone
    // "{" paragraph is not valid JSON and falls through unguarded.
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = 0; i < content.length; i += 1) {
      const ch = content[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        if (depth === 0) {
          const rest = content.slice(i + 1);
          const sep = /^\r?\n(\r?\n|$)/.exec(rest);
          if (sep) {
            try {
              JSON.parse(content.slice(0, i + 1));
              const prefix = content.slice(0, i + 1) + sep[0];
              return { prefix, body: content.slice(prefix.length), format: "json" };
            } catch {
              break;
            }
          }
          break;
        }
      }
    }
  }
  return { prefix: "", body: content, format: null };
}

export function joinFrontmatter(prefix: string, body: string): string {
  if (!prefix) return body;
  const sep = prefix.endsWith("\n") ? "" : "\n";
  return `${prefix}${sep}${body}`;
}

export type GuardHit = { id: string; zh: string; en: string };

const GUARD_RULES: { id: string; zh: string; en: string; pattern: RegExp }[] = [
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
    // Any emphasis wrapper (bold/italic, * or _) is dropped by the
    // serializer because wikiLink is an atom that cannot carry marks.
    id: "bold-wikilink",
    zh: "强调包裹的双链",
    en: "emphasis-wrapped wikilinks",
    pattern: /(\*\*\*|\*\*|\*|___|__|_)(!?\[\[[^\]]+\]\])\1/,
  },
  {
    // Plain `=400x` width (2-4 digits) round-trips via the image
    // tokenizer; every other size form would be dropped/corrupted.
    id: "image-size-suffix",
    zh: "图片尺寸后缀（=400x300 / =x300 等）",
    en: "unsupported image sizing (=400x300, =x300)",
    pattern: /!\[[^\]]*\]\([^)]*=(?:\d+x\d+|x\d+|\d{1}x|\d{5,}x)(?:\s+"[^"]*")?\s*\)/,
  },
  {
    id: "single-tilde",
    zh: "单波浪下标 ~x~",
    en: "single-tilde subscripts",
    // Also the attached form H~2~O (serializer rewrites it to ~~2~~);
    // ~~strike~~ itself must not match.
    pattern: /(?<!~)~[^~\s][^~\n]*?~(?![~])/,
  },
  {
    id: "foldable-callout",
    zh: "可折叠 Callout",
    en: "foldable callouts",
    pattern: /^>[ \t]?\[![A-Za-z][\w-]*\][+-]/m,
  },
  {
    id: "heading-only-wikilink",
    zh: "同页标题双链 [[#…]]",
    en: "same-note heading wikilinks",
    pattern: /!?\[\[#[^\]]+\]\]/,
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
    pattern: /^ {0,3}\[(?!\^)[^\]\n]+\]:[ \t]*\S/m,
  },
  {
    id: "image-in-link",
    zh: "图片链接 [![…](…)](…)",
    en: "images inside links",
    pattern: /\[![^\]]*\]\([^)]*\)\]\([^)]*\)/,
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
    // Autolinks <https://…> and <mail@x> are exempt too.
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

/**
 * Remove fenced code and inline code so examples inside code don't guard,
 * plus angle-bracket link destinations (`[x](<my img.png>)` is not HTML).
 * Inline code honours backtick-run length (`` ``a ` <span>`` ``).
 */
function stripCode(body: string): string {
  return body
    .replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, "")
    .replace(/(`+)[\s\S]*?\1/g, "")
    .replace(/\]\(<[^>\n]*>/g, "](");
}

export function scanGuard(body: string): GuardHit[] {
  const text = stripCode(body);
  const hits: GuardHit[] = [];
  for (const rule of GUARD_RULES) {
    // <details>/<u> have their own ids; don't double-report as raw HTML.
    const haystack =
      rule.id === "raw-html" ? text.replace(/<\/?(details|u)[\s>][^<>]*>/gi, "") : text;
    if (rule.pattern.test(haystack)) hits.push({ id: rule.id, zh: rule.zh, en: rule.en });
  }
  return hits;
}
