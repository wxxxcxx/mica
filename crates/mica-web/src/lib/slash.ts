import { tr } from "./i18n";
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

export const SLASH_ITEMS: SlashItemDef[] = [
  {
    id: "h1",
    group: "basic",
    zh: "标题 1",
    en: "Heading 1",
    descZh: "大章节标题",
    descEn: "Large section heading",
    md: "#",
    kwZh: "标题 一级 大标题",
    kwEn: "h1 heading1 title heading",
  },
  {
    id: "h2",
    group: "basic",
    zh: "标题 2",
    en: "Heading 2",
    descZh: "章节标题",
    descEn: "Section heading",
    md: "##",
    kwZh: "标题 二级 章节",
    kwEn: "h2 heading2 title heading",
  },
  {
    id: "h3",
    group: "basic",
    zh: "标题 3",
    en: "Heading 3",
    descZh: "小节标题",
    descEn: "Subsection heading",
    md: "###",
    kwZh: "标题 三级 小节",
    kwEn: "h3 heading3 title heading",
  },
  {
    id: "h4",
    group: "basic",
    zh: "标题 4",
    en: "Heading 4",
    descZh: "四级标题",
    descEn: "Fourth-level heading",
    md: "####",
    kwZh: "标题 四级",
    kwEn: "h4 heading4 heading",
  },
  {
    id: "h5",
    group: "basic",
    zh: "标题 5",
    en: "Heading 5",
    descZh: "五级标题",
    descEn: "Fifth-level heading",
    md: "#####",
    kwZh: "标题 五级",
    kwEn: "h5 heading5 heading",
  },
  {
    id: "h6",
    group: "basic",
    zh: "标题 6",
    en: "Heading 6",
    descZh: "六级标题",
    descEn: "Sixth-level heading",
    md: "######",
    kwZh: "标题 六级",
    kwEn: "h6 heading6 heading",
  },
  {
    id: "p",
    group: "basic",
    zh: "段落",
    en: "Paragraph",
    descZh: "普通正文",
    descEn: "Plain text",
    md: "¶",
    kwZh: "段落 正文 文本",
    kwEn: "paragraph text body plain",
  },
  {
    id: "quote",
    group: "basic",
    zh: "引用",
    en: "Quote",
    descZh: "左侧竖线引用块",
    descEn: "Block quote with a left bar",
    md: ">",
    kwZh: "引用 引言",
    kwEn: "quote blockquote",
  },
  {
    id: "divider",
    group: "basic",
    zh: "分割线",
    en: "Divider",
    descZh: "水平分割",
    descEn: "Horizontal rule",
    md: "---",
    kwZh: "分割线 分隔线 横线",
    kwEn: "divider hr separator rule",
  },
  {
    id: "ul",
    group: "list",
    zh: "无序列表",
    en: "Bulleted list",
    descZh: "项目符号列表",
    descEn: "Simple bulleted list",
    md: "-",
    kwZh: "无序 列表 项目符号",
    kwEn: "bullet unordered list",
  },
  {
    id: "ol",
    group: "list",
    zh: "有序列表",
    en: "Numbered list",
    descZh: "编号列表",
    descEn: "Numbered list",
    md: "1.",
    kwZh: "有序 列表 编号 数字",
    kwEn: "ordered numbered list",
  },
  {
    id: "todo",
    group: "list",
    zh: "任务",
    en: "To-do",
    descZh: "可勾选的待办",
    descEn: "Checkable task",
    md: "- [ ]",
    kwZh: "任务 待办 勾选",
    kwEn: "todo task checkbox check",
  },
  {
    id: "table",
    group: "insert",
    zh: "表格",
    en: "Table",
    descZh: "Markdown 表格 · Tab 跳格",
    descEn: "Markdown table · Tab between cells",
    md: "| |",
    kwZh: "表格",
    kwEn: "table grid",
  },
  {
    id: "code",
    group: "insert",
    zh: "代码块",
    en: "Code block",
    descZh: "代码与语言标识，不执行代码",
    descEn: "Code block with language; code never runs",
    md: "```",
    kwZh: "代码 代码块",
    kwEn: "code snippet block",
  },
  {
    id: "wikilink",
    group: "insert",
    zh: "双链",
    en: "Wiki link",
    descZh: "链接到已有笔记",
    descEn: "Link to an existing note",
    md: "[[]]",
    kwZh: "双链 链接 笔记",
    kwEn: "wikilink link note",
  },
  {
    id: "attachment",
    group: "insert",
    zh: "附件",
    en: "Attachment",
    descZh: "插入附件引用",
    descEn: "Insert an attachment reference",
    md: "![[]]",
    kwZh: "附件 文件 上传 图片",
    kwEn: "attachment file upload image",
  },
  {
    id: "tag",
    group: "insert",
    zh: "标签",
    en: "Tag",
    descZh: "给笔记打标签",
    descEn: "Tag this note",
    md: "#",
    kwZh: "标签",
    kwEn: "tag label",
  },
  {
    id: "mermaid",
    group: "extended",
    zh: "Mermaid",
    en: "Mermaid",
    descZh: "用文字画流程图",
    descEn: "Diagrams from text",
    md: "```mermaid",
    kwZh: "流程图 图表 图",
    kwEn: "mermaid flowchart diagram graph",
  },
  {
    id: "math",
    group: "extended",
    zh: "数学公式",
    en: "Math",
    descZh: "LaTeX 公式块",
    descEn: "LaTeX math block",
    md: "$$",
    kwZh: "公式 数学",
    kwEn: "math formula latex katex",
  },
  {
    id: "callout",
    group: "extended",
    zh: "Callout",
    en: "Callout",
    descZh: "提示框 · 醒目的提醒块",
    descEn: "Highlighted callout block",
    md: "> [!note]",
    kwZh: "提示框 提醒 警告",
    kwEn: "callout note warning tip",
  },
];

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
