import { tr } from "./i18n";
import { slashCatalogueSpecs } from "@/components/tiptap/element-framework/registry";
import type { Lang } from "./i18n";

export type SlashGroupId = "basic" | "list" | "insert" | "extended";

export type SlashItemDef = {
  id: string;
  group: SlashGroupId;
  zh: string;
  en: string;
  descZh: string;
  descEn: string;
  md: string;
  kwZh: string;
  kwEn: string;
};

const SLASH_GROUP_ORDER: SlashGroupId[] = ["basic", "list", "insert", "extended"];

export function slashGroupLabel(group: SlashGroupId, lang: Lang): string {
  switch (group) {
    case "basic":
      return tr(lang, "基础", "Basic");
    case "list":
      return tr(lang, "列表", "Lists");
    case "insert":
      return tr(lang, "插入", "Insert");
    case "extended":
      return tr(lang, "扩展", "Extensions");
  }
}

/**
 * The slash catalogue, generated from the element registry
 * (each element declares its own slash entry; see
 * components/tiptap/elements). This module keeps only the
 * ranking/filtering and context rules over that catalogue.
 */
export const SLASH_ITEMS: SlashItemDef[] = slashCatalogueSpecs().map(
  (spec) => ({
    id: spec.id,
    group: spec.group,
    zh: spec.label.zh,
    en: spec.label.en,
    descZh: spec.desc.zh,
    descEn: spec.desc.en,
    md: spec.md,
    kwZh: spec.kwZh,
    kwEn: spec.kwEn,
  }),
);

export function slashItemTitle(item: SlashItemDef, lang: Lang): string {
  return lang === "zh" ? item.zh : item.en;
}

export function slashItemDesc(item: SlashItemDef, lang: Lang): string {
  return lang === "zh" ? item.descZh : item.descEn;
}

function norm(value: string): string {
  return value.toLowerCase().replace(/\s+/g, "");
}

function subsequence(needle: string, haystack: string): boolean {
  let index = 0;
  for (let i = 0; i < haystack.length && index < needle.length; i += 1) {
    if (haystack[i] === needle[index]) index += 1;
  }
  return index === needle.length;
}

function scoreItem(item: SlashItemDef, query: string, lang: Lang): number {
  const q = norm(query);
  if (!q) return 1;
  const fields = [
    slashItemTitle(item, lang),
    slashItemDesc(item, lang),
    item.md,
    item.id,
    lang === "zh" ? item.kwZh : item.kwEn,
    `${item.kwZh} ${item.kwEn}`,
  ];
  let best = 0;
  for (const field of fields) {
    const hay = norm(field);
    if (hay === q) best = Math.max(best, 100);
    else if (hay.startsWith(q)) best = Math.max(best, 82);
    else if (hay.includes(q)) best = Math.max(best, 62);
    else if (subsequence(q, hay)) best = Math.max(best, 40);
    for (const token of field.toLowerCase().split(/\s+/)) {
      const normalizedToken = norm(token);
      if (normalizedToken === q) best = Math.max(best, 95);
      else if (normalizedToken.startsWith(q)) best = Math.max(best, 86);
    }
  }
  return best;
}

export function filterSlashItems(query: string, lang: Lang): SlashItemDef[] {
  const hasQuery = norm(query).length > 0;
  return SLASH_ITEMS.map((item, index) => ({ item, index, score: scoreItem(item, query, lang) }))
    .filter((entry) => entry.score > 0)
    .sort((left, right) => {
      // With a query, match quality wins over group order: `/tab`
      // must offer Table first, not the basic-group Quote whose
      // description merely contains t…a…b as a subsequence. The
      // empty-query menu keeps the grouped catalogue order.
      if (hasQuery && right.score !== left.score) return right.score - left.score;
      const groupDiff =
        SLASH_GROUP_ORDER.indexOf(left.item.group) - SLASH_GROUP_ORDER.indexOf(right.item.group);
      if (groupDiff !== 0) return groupDiff;
      if (right.score !== left.score) return right.score - left.score;
      return left.index - right.index;
    })
    .map((entry) => entry.item);
}

/**
 * Where the slash menu was opened. Block insertion that is legal at the
 * top level corrupts structure inside a table cell (Markdown cells hold
 * inline content only), a list item (first child must stay a paragraph),
 * or a callout/quote (tables, nested callouts and block atoms lift out
 * or nest illegally when inserted at the caret). Entries are filtered
 * by context, and runSlash re-checks before executing.
 */
export type SlashContext = "top" | "cell" | "list" | "callout" | "quote";

const SLASH_INLINE_IDS = ["wikilink", "attachment", "tag", "file", "upload"];
const SLASH_ALLOWED: Record<SlashContext, ReadonlySet<string> | null> = {
  top: null, // everything
  cell: new Set(SLASH_INLINE_IDS),
  list: new Set(["p", "ul", "ol", "todo", ...SLASH_INLINE_IDS]),
  callout: new Set([
    "p",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "quote",
    "ul",
    "ol",
    "todo",
    "code",
    "mermaid",
    "divider",
    ...SLASH_INLINE_IDS,
  ]),
  quote: new Set([
    "p",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "quote",
    "ul",
    "ol",
    "todo",
    "code",
    "mermaid",
    "divider",
    ...SLASH_INLINE_IDS,
  ]),
};

/**
 * `id` is a slash item id, or a synthetic entry kind: `turn`,
 * `template`, `action`, `toc`, `toggle`, `linkCard`, `file`.
 * Turn/template/action entries act on the top-level block, so they are
 * top-level only.
 */
export function slashAllowedInContext(id: string, context: SlashContext): boolean {
  const allowed = SLASH_ALLOWED[context];
  if (allowed === null) return true;
  return allowed.has(id);
}
