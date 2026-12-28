import {
  FileText,
  Hash,
  HeartPulse,
  Home,
  Inbox,
  LayoutTemplate,
  Moon,
  Network,
  Paperclip,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Sun,
  Trash2,
} from "lucide-react";
import { trCurrent } from "@/lib/i18n";
import { getPrefs } from "@/lib/prefs";
import type { ViewName } from "./Sidebar";

// One command list shared by the search page and the command palette
// (design: 桌面命令面板同一套内容). The palette additionally offers
// "full-text results", which is the search page itself, so that entry
// only appears when the caller passes onOpenFullSearch.
export type AppCommand = {
  key: string;
  label: string;
  hint: string;
  icon: React.ReactNode;
  keywords: string;
  run: () => void;
};

export type CommandActions = {
  onNavigate: (view: ViewName) => void;
  onNewNote: () => void;
  onReindex: () => void;
  onToggleTheme: () => void;
  onToggleSource: () => void;
  onOpenFullSearch?: (query: string) => void;
};

export function buildCommands(query: string, actions: CommandActions): AppCommand[] {
  const { onNavigate, onNewNote, onReindex, onToggleTheme, onToggleSource, onOpenFullSearch } = actions;
  const commands: AppCommand[] = [
    {
      key: "new",
      label: trCurrent("新建笔记", "New note"),
      hint: trCurrent("先选模板（空白默认）", "Pick a template (blank by default)"),
      icon: <Plus className="size-4" />,
      keywords: "new note create 新建 笔记",
      run: onNewNote,
    },
  ];
  if (onOpenFullSearch) {
    commands.push({
      key: "full-search",
      label: trCurrent("全文搜索结果", "Full-text search results"),
      hint: trCurrent("按标题、正文、标签查找", "Search title, body and tags"),
      icon: <Search className="size-4" />,
      keywords: "search full text 全文 搜索",
      run: () => onOpenFullSearch(query.trim()),
    });
  }
  commands.push(
    {
      key: "inbox",
      label: trCurrent("打开收件箱", "Open inbox"),
      hint: trCurrent("随手记下的想法", "Quick captures"),
      icon: <Inbox className="size-4" />,
      keywords: "inbox capture 收件箱",
      run: () => onNavigate("inbox"),
    },
    {
      key: "files",
      label: trCurrent("打开文件", "Open files"),
      hint: trCurrent("浏览收藏、最近与文件夹", "Browse favorites, recent and folders"),
      icon: <FileText className="size-4" />,
      keywords: "files folder 文件 文件夹",
      run: () => onNavigate("files"),
    },
    {
      key: "graph",
      label: trCurrent("打开图谱", "Open graph"),
      hint: trCurrent("查看笔记之间的链接", "Explore note links"),
      icon: <Network className="size-4" />,
      keywords: "graph links 图谱",
      run: () => onNavigate("graph"),
    },
    {
      key: "templates",
      label: trCurrent("打开模板管理", "Open templates"),
      hint: trCurrent("维护新建笔记模板", "Manage note templates"),
      icon: <LayoutTemplate className="size-4" />,
      keywords: "template 模板",
      run: () => onNavigate("templates"),
    },
    {
      key: "tags",
      label: trCurrent("打开标签管理", "Open tag manager"),
      hint: trCurrent("重命名、合并与清理标签", "Rename, merge and clean tags"),
      icon: <Hash className="size-4" />,
      keywords: "tags 标签",
      run: () => onNavigate("tags"),
    },
    {
      key: "health",
      label: trCurrent("打开库健康", "Open vault health"),
      hint: trCurrent("死链 / 孤儿 / 缺失附件 / 解析错误", "Broken links, orphans, missing assets"),
      icon: <HeartPulse className="size-4" />,
      keywords: "health audit 库健康",
      run: () => onNavigate("health"),
    },
    {
      key: "attachments",
      label: trCurrent("打开附件管理", "Open attachments"),
      hint: trCurrent("附件与孤儿清理", "Attachments and orphan cleanup"),
      icon: <Paperclip className="size-4" />,
      keywords: "attachments 附件",
      run: () => onNavigate("attachments"),
    },
    {
      key: "trash",
      label: trCurrent("打开回收站", "Open trash"),
      hint: trCurrent("恢复或彻底删除已删笔记", "Restore or delete trashed notes"),
      icon: <Trash2 className="size-4" />,
      keywords: "trash 回收站",
      run: () => onNavigate("trash"),
    },
    {
      key: "settings",
      label: trCurrent("打开设置", "Open settings"),
      hint: trCurrent("通用、外观、编辑器与存储", "General, appearance, editor and storage"),
      icon: <Settings className="size-4" />,
      keywords: "settings 设置",
      run: () => onNavigate("settings"),
    },
    {
      key: "source",
      label: trCurrent("Markdown 源码", "Markdown source"),
      hint: trCurrent("切换当前笔记的原文模式", "Toggle source mode for the current note"),
      icon: <FileText className="size-4" />,
      keywords: "source markdown 源码",
      run: onToggleSource,
    },
    {
      key: "home",
      label: trCurrent("回到主页", "Go home"),
      hint: trCurrent("最近编辑与库概览", "Recent edits and vault overview"),
      icon: <Home className="size-4" />,
      keywords: "home 主页",
      run: () => onNavigate("home"),
    },
    {
      key: "reindex",
      label: trCurrent("重建索引", "Rebuild index"),
      hint: trCurrent("重新整理全部笔记的搜索索引", "Rebuild the search index for all notes"),
      icon: <RefreshCw className="size-4" />,
      keywords: "reindex rebuild 重建 索引",
      run: onReindex,
    },
    {
      key: "theme",
      label: trCurrent("切换明暗主题", "Toggle light / dark"),
      hint: trCurrent("切换浅色与深色外观", "Switch light and dark appearance"),
      icon: getPrefs().themeMode === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />,
      keywords: "theme dark light 主题",
      run: onToggleTheme,
    },
  );
  return commands;
}

/** Shared matching: label, hint and keywords, case-insensitive. */
export function matchCommands<T extends AppCommand>(commands: T[], rawQuery: string): T[] {
  const q = rawQuery.trim().toLowerCase().replace(/^#/, "");
  if (!q) return commands;
  return commands.filter((command) =>
    `${command.label} ${command.hint} ${command.keywords}`.toLowerCase().includes(q),
  );
}
