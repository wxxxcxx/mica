// Prototype custom extensions for Mica syntax that stock Tiptap does not
// round-trip: wikilinks, wiki embeds (image width / note embed), GitHub-style
// callouts, and <br> cell line breaks. Highlight (==), mathematics ($ / $$),
// Mermaid (fenced codeBlock), GFM tables and task lists are stock and are
// covered by roundtrip.test.mjs without custom code.
//
// This file is an evaluation prototype only. It is not imported by the Mica
// editor (crates/mica-web) and must not be wired in without the migration
// decision in docs/adr/0019-tiptap-migration.md.
import { Node, mergeAttributes } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { TableKit } from "@tiptap/extension-table";
import { TaskList } from "@tiptap/extension-task-list";
import { TaskItem } from "@tiptap/extension-task-item";
import { Highlight } from "@tiptap/extension-highlight";
import { Image } from "@tiptap/extension-image";
import { Placeholder } from "@tiptap/extension-placeholder";
import { InlineMath, BlockMath } from "@tiptap/extension-mathematics";
import { Link } from "@tiptap/extension-link";
import { HardBreak } from "@tiptap/extension-hard-break";

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i;

/** Split `target#heading` plus `|alias` parts. `\|` is the table-escaped form. */
function splitWikiInner(inner) {
  const parts = inner.split(/\\?\|/).map((part) => part.trim());
  const [targetPart, ...aliasParts] = parts;
  const hash = targetPart.indexOf("#");
  return {
    target: (hash === -1 ? targetPart : targetPart.slice(0, hash)).trim(),
    heading: hash === -1 ? null : targetPart.slice(hash + 1).trim() || null,
    aliasParts,
  };
}

function joinWiki(target, heading, aliasParts) {
  const head = heading ? `${target}#${heading}` : target;
  return aliasParts.length ? `${head}|${aliasParts.join("|")}` : head;
}

/**
 * Inline atom for `[[target]]`, `[[target|alias]]`, `[[target#heading|alias]]`.
 * Atom (not a mark) because the display text is derived from attrs and the
 * target must survive editing the label; navigation/completion are editor UI
 * concerns layered on top (click handler / suggestion plugin).
 */
export const WikiLink = Node.create({
  name: "wikiLink",
  group: "inline",
  inline: true,
  atom: true,
  priority: 1050,
  addAttributes() {
    return {
      target: { default: "" },
      heading: { default: null },
      alias: { default: null },
    };
  },
  parseHTML() {
    return [{ tag: 'a[data-type="wiki-link"]' }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const label = node.attrs.alias || node.attrs.target;
    return [
      "a",
      mergeAttributes(HTMLAttributes, {
        "data-type": "wiki-link",
        "data-target": node.attrs.target,
        href: "#",
      }),
      label,
    ];
  },
  markdownTokenizer: {
    name: "wikiLink",
    level: "inline",
    start: (src) => src.indexOf("[["),
    tokenize(src) {
      const match = /^\[\[([^\]\n]+)\]\]/.exec(src);
      if (!match) return undefined;
      const { target, heading, aliasParts } = splitWikiInner(match[1]);
      if (!target) return undefined;
      return {
        type: "wikiLink",
        raw: match[0],
        target,
        heading,
        alias: aliasParts.length ? aliasParts.join("|") : null,
      };
    },
  },
  parseMarkdown(token) {
    return {
      type: "wikiLink",
      attrs: { target: token.target, heading: token.heading, alias: token.alias },
    };
  },
  renderMarkdown(node) {
    const { target, heading, alias } = node.attrs;
    return `[[${joinWiki(target, heading, alias ? [alias] : [])}]]`;
  },
});

/**
 * Inline atom for `![[img.png|400]]`, `![[img.png|caption|400]]` and note
 * embeds `![[Note]]` / `![[Note#heading|alias]]`. Image embeds structure the
 * alias into caption + width (the approved Obsidian convention); non-image
 * embeds keep the alias verbatim. A standalone embed sits in its own
 * paragraph, matching how Mica renders it today; block-level image sizing /
 * resize handles are a NodeView concern, not a schema change.
 */
export const WikiEmbed = Node.create({
  name: "wikiEmbed",
  group: "inline",
  inline: true,
  atom: true,
  priority: 1100,
  addAttributes() {
    return {
      target: { default: "" },
      heading: { default: null },
      alias: { default: null },
      caption: { default: "" },
      width: { default: null },
    };
  },
  parseHTML() {
    return [{ tag: '[data-type="wiki-embed"]' }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const { target, caption, width } = node.attrs;
    if (IMAGE_EXT.test(target)) {
      return [
        "img",
        mergeAttributes(HTMLAttributes, {
          "data-type": "wiki-embed",
          src: target,
          alt: caption || target,
          ...(width ? { width } : {}),
        }),
      ];
    }
    return [
      "span",
      mergeAttributes(HTMLAttributes, { "data-type": "wiki-embed", "data-target": target }),
      node.attrs.alias || target,
    ];
  },
  markdownTokenizer: {
    name: "wikiEmbed",
    level: "inline",
    start: (src) => src.indexOf("![["),
    tokenize(src) {
      const match = /^!\[\[([^\]\n]+)\]\]/.exec(src);
      if (!match) return undefined;
      const { target, heading, aliasParts } = splitWikiInner(match[1]);
      if (!target) return undefined;
      let alias = null;
      let caption = "";
      let width = null;
      if (IMAGE_EXT.test(target)) {
        const last = aliasParts[aliasParts.length - 1] ?? "";
        if (/^\d{2,4}$/.test(last)) {
          width = Number(last);
          caption = aliasParts.slice(0, -1).join("|");
        } else {
          caption = aliasParts.join("|");
        }
      } else {
        alias = aliasParts.length ? aliasParts.join("|") : null;
      }
      return { type: "wikiEmbed", raw: match[0], target, heading, alias, caption, width };
    },
  },
  parseMarkdown(token) {
    return {
      type: "wikiEmbed",
      attrs: {
        target: token.target,
        heading: token.heading,
        alias: token.alias,
        caption: token.caption,
        width: token.width,
      },
    };
  },
  renderMarkdown(node) {
    const { target, heading, alias, caption, width } = node.attrs;
    if (IMAGE_EXT.test(target)) {
      const parts = [];
      if (caption) parts.push(caption);
      if (width) parts.push(String(width));
      return `![[${joinWiki(target, heading, parts)}]]`;
    }
    return `![[${joinWiki(target, heading, alias ? [alias] : [])}]]`;
  },
});

/**
 * Block node for GitHub-style callouts:
 *   > [!NOTE] Optional title
 *   > Body blocks (paragraphs, lists, quotes, tables...)
 * `kind` keeps the source casing so `[!note]` and `[!NOTE]` both round-trip;
 * the type-switch UI writes whichever casing Mica standardises on. `title`
 * is a raw inline-Markdown string (formatting inside it survives verbatim
 * but is edited as plain text in the prototype; see the gap list).
 * Mica semantics: a first-line remainder with no body lines is the body,
 * not a title, and renders back in the same single-line form.
 */
export const Callout = Node.create({
  name: "callout",
  group: "block",
  content: "block+",
  defining: true,
  priority: 1000,
  addAttributes() {
    return {
      kind: { default: "NOTE" },
      title: { default: "" },
      // Source-form fidelity: true when parsed from `> [!NOTE] body` with no
      // following lines, so it renders back in that form instead of growing
      // a second line. Editor-created callouts default to the two-line form.
      inlineBody: { default: false },
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-type="callout"]' }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-type": "callout",
        "data-kind": String(node.attrs.kind).toLowerCase(),
      }),
      0,
    ];
  },
  markdownTokenizer: {
    name: "callout",
    level: "block",
    start: (src) => {
      const index = src.search(/^>[ \t]?\[![A-Za-z][\w-]*\]/m);
      return index;
    },
    tokenize(src, _tokens, lexer) {
      const match = /^>[ \t]?\[!([A-Za-z][\w-]*)\][ \t]*([^\n]*)(?:\n((?:>[^\n]*(?:\n|$))*))?/.exec(src);
      if (!match) return undefined;
      const kind = match[1];
      const rest = match[2].trim();
      const bodyRaw = (match[3] ?? "")
        .split("\n")
        .map((line) => line.replace(/^>[ \t]?/, ""))
        .join("\n")
        .replace(/\n+$/, "");
      const hasBody = bodyRaw.trim().length > 0;
      const title = hasBody ? rest : "";
      const body = hasBody ? bodyRaw : rest;
      const inlineBody = !hasBody && rest.length > 0;
      return {
        type: "callout",
        raw: match[0].replace(/\n$/, ""),
        kind,
        title,
        inlineBody,
        tokens: body ? lexer.blockTokens(`${body}\n`) : [],
      };
    },
  },
  parseMarkdown(token, helpers) {
    const content = helpers.parseChildren(token.tokens ?? []);
    return {
      type: "callout",
      attrs: { kind: token.kind, title: token.title, inlineBody: token.inlineBody },
      content: content.length ? content : [{ type: "paragraph" }],
    };
  },
  renderMarkdown(node, helpers) {
    const { kind, title, inlineBody } = node.attrs;
    const body = helpers.renderChildren(node.content ?? [], "\n\n").replace(/\n+$/, "");
    // Single-paragraph body without a title keeps the single-line form.
    const singleLine =
      inlineBody &&
      !title &&
      (node.content ?? []).length === 1 &&
      node.content[0].type === "paragraph" &&
      !body.includes("\n");
    if (singleLine) return `> [!${kind}]${body ? ` ${body}` : ""}`;
    const header = `> [!${kind}]${title ? ` ${title}` : ""}`;
    if (!body) return header;
    const quoted = body
      .split("\n")
      .map((line) => (line ? `> ${line}` : ">"))
      .join("\n");
    return `${header}\n${quoted}`;
  },
});

/**
 * Stock HardBreak only tokenises the two-space / backslash forms; the
 * approved table-cell line break is a literal `<br>`, which marked hands
 * over as inline HTML and the serializer then escapes to `&lt;br&gt;`.
 * Tokenising `<br>` into hardBreak fixes the cell case: the table renderer
 * converts the hardBreak newline back to `<br>`. Outside tables the same
 * node renders as the two-space hard break (normalisation, documented).
 */
export const MicaHardBreak = HardBreak.extend({
  markdownTokenizer: {
    name: "br",
    level: "inline",
    start: (src) => src.search(/<br\s*\/?>/i),
    tokenize(src) {
      const match = /^<br\s*\/?>/i.exec(src);
      if (!match) return undefined;
      return { type: "br", raw: match[0] };
    },
  },
});

/**
 * The extension set the prototype validates headlessly. DragHandle, Bubble /
 * Floating menus, Suggestion (slash + wikilink completion), FileHandler and
 * CodeBlockLowlight are editor-UI extensions: installed and inventoried in
 * docs/design/tiptap-migration.md, but they add no Markdown syntax, so they
 * are not part of the round-trip harness. StarterKit's Underline is disabled
 * (Mica dropped underline); Link stays enabled from StarterKit.
 */
/**
 * Stock InlineMath tokenises `$5 and $10` as math ("5 and"), corrupting
 * prices. The strict form requires non-space characters adjacent to both
 * delimiters, matching common Markdown math conventions. Its editor input
 * rule still uses `$$...$$` for inline math (Notion convention); Mica uses
 * `$...$` inline / `$$...$$` block, so the input rules must be replaced in
 * the real editor even though Markdown parse/render already match Mica.
 */
export const MicaInlineMath = InlineMath.extend({
  markdownTokenizer: {
    name: "inlineMath",
    level: "inline",
    start: (src) => src.indexOf("$"),
    tokenize(src) {
      const match = /^\$([^\s$](?:[^$\n]*[^\s$])?)\$(?!\$)/.exec(src);
      if (!match) return undefined;
      return { type: "inlineMath", raw: match[0], latex: match[1].trim() };
    },
  },
});

/** Angle-bracket destinations for paths containing spaces (asset names). */
function angleDest(dest) {
  return /[\s()]/.test(dest) ? `<${dest.replace(/>/g, "%3E")}>` : dest;
}

export const MicaLink = Link.extend({
  renderMarkdown(node, helpers) {
    const href = angleDest(node.attrs?.href ?? "");
    const title = String(node.attrs?.title ?? "").replace(/["\\]/g, "\\$&");
    const text = helpers.renderChildren(node);
    return title ? `[${text}](${href} "${title}")` : `[${text}](${href})`;
  },
});

export const MicaImage = Image.extend({
  renderMarkdown(node) {
    const src = angleDest(node.attrs?.src ?? "");
    const alt = node.attrs?.alt ?? "";
    const title = String(node.attrs?.title ?? "").replace(/["\\]/g, "\\$&");
    return title ? `![${alt}](${src} "${title}")` : `![${alt}](${src})`;
  },
});

export function prototypeExtensions() {
  return [
    StarterKit.configure({ hardBreak: false, underline: false, link: false }),
    MicaHardBreak,
    MicaLink.configure({ openOnClick: false }),
    TableKit.configure({ table: { resizable: false } }),
    TaskList,
    TaskItem.configure({ nested: true }),
    Highlight,
    MicaImage,
    Placeholder,
    MicaInlineMath,
    BlockMath,
    WikiEmbed,
    WikiLink,
    Callout,
  ];
}
