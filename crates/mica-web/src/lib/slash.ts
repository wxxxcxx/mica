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

export type SlashSkeleton = {
  content: string;
  selection?: { start: number; end: number };
  openCompletion?: "wiki" | "embed";
  newBlockAfter?: boolean;
  emptyParagraph?: boolean;
};

export const SLASH_GROUP_ORDER: SlashGroupId[] = ["basic", "list", "insert", "extended"];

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

export function slashSkeleton(item: SlashItemDef, lang: Lang): SlashSkeleton {
  switch (item.id) {
    case "h1":
      return { content: "# ", selection: { start: 2, end: 2 } };
    case "h2":
      return { content: "## ", selection: { start: 3, end: 3 } };
    case "h3":
      return { content: "### ", selection: { start: 4, end: 4 } };
    case "p":
      return { content: "", selection: { start: 0, end: 0 }, emptyParagraph: true };
    case "quote":
      return { content: "> ", selection: { start: 2, end: 2 } };
    case "divider":
      return { content: "---", newBlockAfter: true };
    case "ul":
      return { content: "- ", selection: { start: 2, end: 2 } };
    case "ol":
      return { content: "1. ", selection: { start: 3, end: 3 } };
    case "todo":
      return { content: "- [ ] ", selection: { start: 6, end: 6 } };
    case "table": {
      const h1 = tr(lang, "名称", "Name");
      const h2 = tr(lang, "状态", "Status");
      const h3 = tr(lang, "备注", "Notes");
      const content = `| ${h1} | ${h2} | ${h3} |\n| --- | --- | --- |\n|  |  |  |`;
      const start = content.indexOf(h1);
      return { content, selection: { start, end: start + h1.length } };
    }
    case "code": {
      const placeholder = tr(lang, "// 在这里写代码", "// write code here");
      const content = `\`\`\`\n${placeholder}\n\`\`\``;
      return { content, selection: { start: 4, end: 4 + placeholder.length } };
    }
    case "wikilink":
      return { content: "[[", selection: { start: 2, end: 2 }, openCompletion: "wiki" };
    case "attachment":
      return { content: "![[", selection: { start: 3, end: 3 }, openCompletion: "embed" };
    case "tag":
      return { content: "#", selection: { start: 1, end: 1 } };
    case "mermaid": {
      const placeholder = tr(lang, "graph LR\n  开始 --> 结束", "graph LR\n  Start --> End");
      const content = `\`\`\`mermaid\n${placeholder}\n\`\`\``;
      return { content, selection: { start: 11, end: 11 + placeholder.length } };
    }
    case "math": {
      const formula = "E = mc^2";
      return { content: `$$\n${formula}\n$$`, selection: { start: 3, end: 3 + formula.length } };
    }
    case "callout": {
      const placeholder = tr(lang, "写下值得高亮的一句。", "Write something worth highlighting.");
      const prefix = "> [!note] ";
      return {
        content: `${prefix}${placeholder}`,
        selection: { start: prefix.length, end: prefix.length + placeholder.length },
      };
    }
    default:
      return { content: "" };
  }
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
  return SLASH_ITEMS.map((item, index) => ({ item, index, score: scoreItem(item, query, lang) }))
    .filter((entry) => entry.score > 0)
    .sort((left, right) => {
      const groupDiff =
        SLASH_GROUP_ORDER.indexOf(left.item.group) - SLASH_GROUP_ORDER.indexOf(right.item.group);
      if (groupDiff !== 0) return groupDiff;
      if (right.score !== left.score) return right.score - left.score;
      return left.index - right.index;
    })
    .map((entry) => entry.item);
}
