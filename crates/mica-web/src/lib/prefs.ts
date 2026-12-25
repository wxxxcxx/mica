import type { Lang } from "./i18n";

export type ThemeMode = "system" | "light" | "dark";

export type ShortcutBinding = {
  mod: boolean;
  alt: boolean;
  shift: boolean;
  key: string;
};

export type ShortcutDef = {
  id: string;
  zh: string;
  en: string;
  group: "nav" | "note" | "view";
  def: ShortcutBinding | null;
};

export type Prefs = {
  themeMode: ThemeMode;
  language: Lang;
  startup: "home" | "last" | "inbox";
  newNoteLocation: "root" | "current";
  newNoteTemplatePicker: boolean;
  captureOpen: boolean;
  dateFormat: "relative" | "absolute";
  timezone: string;
  compact: boolean;
  showCover: boolean;
  pageWidth: "narrow" | "standard" | "wide";
  editorFont: number;
  textFont: string;
  monoFont: string;
  lineHeight: "compact" | "standard" | "loose";
  spellcheck: boolean;
  wikiComplete: boolean;
  mdShortcuts: boolean;
  shortcuts: Record<string, ShortcutBinding | null>;
};

const B = (key: string, mod = true, shift = false, alt = false): ShortcutBinding => ({
  mod,
  shift,
  alt,
  key,
});

export const SHORTCUT_DEFS: ShortcutDef[] = [
  { id: "commandPalette", zh: "打开搜索 / 命令面板", en: "Open search / command palette", group: "nav", def: B("k") },
  { id: "search", zh: "全文搜索", en: "Search notes", group: "nav", def: B("f", true, true) },
  { id: "settings", zh: "打开设置", en: "Open settings", group: "nav", def: B(",") },
  { id: "goHome", zh: "回到主页", en: "Go home", group: "nav", def: B("h", true, true) },
  { id: "newNote", zh: "新建笔记", en: "New note", group: "note", def: B("n") },
  { id: "save", zh: "保存当前笔记", en: "Save current note", group: "note", def: B("s") },
  { id: "markdownSource", zh: "切换 Markdown 源码模式", en: "Toggle Markdown source mode", group: "note", def: B("m", true, true) },
  { id: "toggleSidebar", zh: "收起 / 展开侧栏", en: "Toggle sidebar", group: "view", def: B("\\") },
  { id: "toggleRight", zh: "收起 / 展开右侧面板", en: "Toggle right panel", group: "view", def: B(".") },
];

export const DEFAULT_PREFS: Prefs = {
  themeMode: "system",
  language: "en",
  startup: "home",
  newNoteLocation: "root",
  newNoteTemplatePicker: true,
  captureOpen: false,
  dateFormat: "relative",
  timezone: "system",
  compact: false,
  showCover: true,
  pageWidth: "standard",
  editorFont: 16,
  textFont: "system-sans",
  monoFont: "system-mono",
  lineHeight: "standard",
  spellcheck: false,
  wikiComplete: true,
  mdShortcuts: true,
  shortcuts: Object.fromEntries(SHORTCUT_DEFS.map((d) => [d.id, d.def])),
};

const STORAGE_KEY = "mica.prefs.v1";

export function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return structuredClone(DEFAULT_PREFS);
    const parsed = JSON.parse(raw) as Partial<Prefs>;
    return {
      ...structuredClone(DEFAULT_PREFS),
      ...parsed,
      shortcuts: {
        ...DEFAULT_PREFS.shortcuts,
        ...(parsed.shortcuts ?? {}),
      },
    };
  } catch {
    return structuredClone(DEFAULT_PREFS);
  }
}

export function savePrefs(prefs: Prefs) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // storage may be unavailable; preferences stay in memory for this session
  }
}

export function bindingText(binding: ShortcutBinding | null | undefined, isMac: boolean): string {
  if (!binding) return "—";
  const parts: string[] = [];
  if (binding.mod) parts.push(isMac ? "⌘" : "Ctrl");
  if (binding.alt) parts.push(isMac ? "⌥" : "Alt");
  if (binding.shift) parts.push(isMac ? "⇧" : "Shift");
  const keyLabel = binding.key.length === 1 ? binding.key.toUpperCase() : binding.key;
  parts.push(keyLabel);
  return parts.join("+");
}

export function sameBinding(a: ShortcutBinding | null | undefined, b: ShortcutBinding | null | undefined): boolean {
  if (!a || !b) return a === b;
  return a.mod === b.mod && a.alt === b.alt && a.shift === b.shift && a.key.toLowerCase() === b.key.toLowerCase();
}

export function bindingFromEvent(event: KeyboardEvent): ShortcutBinding | null {
  const modifierOnly = ["Control", "Meta", "Alt", "Shift"];
  if (modifierOnly.includes(event.key)) return null;
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (key === "Escape") return null;
  return {
    mod: event.metaKey || event.ctrlKey,
    alt: event.altKey,
    shift: event.shiftKey,
    key,
  };
}

export function matchesShortcut(event: KeyboardEvent, binding: ShortcutBinding | null | undefined): boolean {
  if (!binding) return false;
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  return (
    (event.metaKey || event.ctrlKey) === binding.mod &&
    event.altKey === binding.alt &&
    event.shiftKey === binding.shift &&
    key.toLowerCase() === binding.key.toLowerCase()
  );
}
