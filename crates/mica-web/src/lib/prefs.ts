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
  descZh: string;
  descEn: string;
  group: "nav" | "edit";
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

// Shortcut table follows docs/design/ui-design.html (13 items, same
// defaults). Two implemented extras the design table omits are kept:
// full-text search and save. ⌘L is browser-reserved on Windows/Linux
// (address bar), so that default differs off Mac, exactly as the
// design specifies. Markdown source is Mod-Shift-E on every platform:
// plain Mod-E is the editor's inline-code key, and a configurable
// global binding must not shadow a fixed editor key.
const IS_APPLE =
  typeof navigator !== "undefined" &&
  (/Mac|iPhone|iPad|iPod/.test(navigator.platform || "") ||
    /Mac OS X|iPhone|iPad/.test(navigator.userAgent || ""));

export const SHORTCUT_DEFS: ShortcutDef[] = [
  { id: "commandPalette", zh: "命令面板", en: "Command palette", descZh: "搜索笔记、标签与命令；再按一次关闭。", descEn: "Search notes, tags and commands; press again to close.", group: "nav", def: B("k") },
  { id: "search", zh: "全文搜索", en: "Full-text search", descZh: "打开全文搜索结果页，按标题、正文与标签查找。", descEn: "Open the full-text results page (title, body and tags).", group: "nav", def: B("f", true, true) },
  { id: "settings", zh: "设置", en: "Settings", descZh: "打开设置。", descEn: "Open settings.", group: "nav", def: B(",") },
  { id: "newNote", zh: "新建笔记", en: "New note", descZh: "先选模板（空白默认）创建并打开。默认未绑定，需要时自己设。", descEn: "Pick a template (blank by default), create and open. Unbound by default.", group: "nav", def: null },
  { id: "goHome", zh: "回到主页", en: "Go home", descZh: "回到主页看最近编辑。默认未绑定，需要时自己设。", descEn: "Back to the home page. Unbound by default.", group: "nav", def: null },
  { id: "toggleSidebar", zh: "切换侧边栏", en: "Toggle sidebar", descZh: "收起或展开左侧导航。", descEn: "Collapse or expand the left navigation.", group: "nav", def: B("\\") },
  { id: "toggleRightPanel", zh: "切换右侧面板", en: "Toggle right panel", descZh: "收起或展开大纲、反链等右侧面板。", descEn: "Collapse or expand the outline / backlinks panel.", group: "nav", def: B(".") },
  { id: "navBack", zh: "后退", en: "Back", descZh: "回到上一个看过的页面。", descEn: "Go to the previous page.", group: "nav", def: B("arrowleft", false, false, true) },
  { id: "navForward", zh: "前进", en: "Forward", descZh: "前进到下一个页面。", descEn: "Go to the next page.", group: "nav", def: B("arrowright", false, false, true) },
  { id: "save", zh: "保存当前笔记", en: "Save current note", descZh: "立即保存正在编辑的笔记。", descEn: "Save the note being edited right away.", group: "edit", def: B("s") },
  { id: "markdownSource", zh: "Markdown 源码", en: "Markdown source", descZh: "查看当前笔记的原始 Markdown（与编辑器的行内代码键区分）。", descEn: "View the current note's raw Markdown (kept distinct from the editor's inline-code key).", group: "edit", def: B("e", true, true) },
  { id: "copyLink", zh: "复制双链", en: "Copy link", descZh: "复制当前笔记的 [[双链]]，粘到别的笔记里引用它。", descEn: "Copy the current note's [[wikilink]] to paste elsewhere.", group: "edit", def: IS_APPLE ? B("l") : B("l", false, false, true) },
  { id: "toggleTheme", zh: "切换主题", en: "Toggle theme", descZh: "在浅色与深色之间切换。", descEn: "Switch between light and dark.", group: "edit", def: B("l", true, true) },
  { id: "focusMode", zh: "专注模式", en: "Focus mode", descZh: "隐藏侧栏与右栏，只留正文；Esc 退出。默认未绑定，需要时自己设。", descEn: "Hide both side panels, keep only the text; Esc exits. Unbound by default.", group: "edit", def: null },
  { id: "rebuildIndex", zh: "重建索引", en: "Rebuild index", descZh: "重新整理全部笔记的搜索索引。默认未绑定，需要时自己设。", descEn: "Reorganize the search index. Unbound by default.", group: "edit", def: null },
];

// Superseded defaults: a stored binding still equal to one of these
// was never customized, so it migrates to the current default instead
// of pinning the old binding forever. The Apple Mod-E markdown-source
// default only counts as legacy on Apple, where it was the default;
// elsewhere a stored Mod-E was an explicit choice and is kept (the
// defaultPrevented guard in matchesShortcut still lets the editor's
// inline-code key win inside the editor).
const LEGACY_DEFAULTS: Record<string, ShortcutBinding[]> = {
  goHome: [B("h", true, true)],
  newNote: [B("n")],
  markdownSource: [B("m", true, true), ...(IS_APPLE ? [B("e")] : [])],
};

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
    const stored: Record<string, ShortcutBinding | null> = { ...(parsed.shortcuts ?? {}) };
    // toggleRight was renamed to the design's toggleRightPanel.
    if (stored.toggleRightPanel === undefined && stored.toggleRight !== undefined) {
      stored.toggleRightPanel = stored.toggleRight;
    }
    delete stored.toggleRight;
    for (const [id, legacy] of Object.entries(LEGACY_DEFAULTS)) {
      if (legacy.some((binding) => sameBinding(stored[id], binding))) delete stored[id];
    }
    return {
      ...structuredClone(DEFAULT_PREFS),
      ...parsed,
      shortcuts: {
        ...DEFAULT_PREFS.shortcuts,
        ...stored,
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

const KEY_LABELS: Record<string, string> = {
  arrowleft: "←",
  arrowright: "→",
  arrowup: "↑",
  arrowdown: "↓",
  space: "Space",
  enter: "Enter",
  escape: "Esc",
  tab: "Tab",
  backspace: "⌫",
  delete: "Del",
  home: "Home",
  end: "End",
  pageup: "PgUp",
  pagedown: "PgDn",
};

export function bindingText(binding: ShortcutBinding | null | undefined, isMac: boolean): string {
  if (!binding) return "—";
  const parts: string[] = [];
  if (binding.mod) parts.push(isMac ? "⌘" : "Ctrl");
  if (binding.alt) parts.push(isMac ? "⌥" : "Alt");
  if (binding.shift) parts.push(isMac ? "⇧" : "Shift");
  parts.push(KEY_LABELS[binding.key.toLowerCase()] ?? binding.key.toUpperCase());
  return parts.join(isMac ? "" : "+");
}

export function sameBinding(a: ShortcutBinding | null | undefined, b: ShortcutBinding | null | undefined): boolean {
  if (!a || !b) return a === b;
  return a.mod === b.mod && a.alt === b.alt && a.shift === b.shift && a.key.toLowerCase() === b.key.toLowerCase();
}

// Physical-key normalization (design): letters/digits/punctuation come
// from e.code so Shift+1 still records "1" and bindings don't drift
// across keyboard layouts. Modifier-only presses return null.
const CODE_KEYS: Record<string, string> = {
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  Minus: "-",
  Equal: "=",
  Backquote: "`",
  Space: "space",
};

export function bindingFromEvent(event: KeyboardEvent): ShortcutBinding | null {
  if (event.isComposing || event.keyCode === 229) return null;
  const code = event.code || "";
  let key: string | null = null;
  if (/^Key[A-Z]$/.test(code)) key = code.slice(3).toLowerCase();
  else if (/^Digit[0-9]$/.test(code)) key = code.slice(5);
  else if (/^F([1-9]|1[0-2])$/.test(code)) key = code.toLowerCase();
  else if (CODE_KEYS[code]) key = CODE_KEYS[code];
  else if (
    ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Enter", "Escape", "Tab", "Backspace", "Delete", "Home", "End", "PageUp", "PageDown"].includes(event.key)
  ) {
    key = event.key.toLowerCase();
  } else if (event.key && event.key.length === 1 && !["Meta", "Control", "Alt", "Shift"].includes(event.key)) {
    key = event.key.toLowerCase();
  }
  if (!key) return null;
  return {
    mod: event.metaKey || event.ctrlKey,
    alt: event.altKey,
    shift: event.shiftKey,
    key,
  };
}

/**
 * Whether a global (window-level) shortcut fires for this event.
 *
 * An event another handler already consumed (defaultPrevented) never
 * fires a global shortcut: the ProseMirror keymap preventDefaults the
 * keys it handles (Mod-K link editor, Mod-E inline code, marks, block
 * keys) but does not stopPropagation, so without this guard the same
 * keypress also triggered the global command bound to that combo.
 * Outside the editor nothing consumes those keys first, so the global
 * binding still works there. The one deliberate exception is the
 * command-palette toggle while the palette is open: cmdk consumes
 * Ctrl-K for its vim-style selection movement, and the toggle must
 * still close the palette (the editor cannot be focused then, so no
 * double trigger is possible).
 */
export function matchesShortcut(
  event: KeyboardEvent,
  binding: ShortcutBinding | null | undefined,
  options?: { ignoreDefaultPrevented?: boolean },
): boolean {
  if (!binding) return false;
  if (event.defaultPrevented && !options?.ignoreDefaultPrevented) return false;
  return sameBinding(bindingFromEvent(event), binding);
}

// Ambient preferences store. Language, theme and the rest of Prefs
// are environment state, not component parameters: React reads them
// through usePreferences/useTranslation/useThemePreference
// (app/preferences.tsx), non-React code (editor extensions, pure
// helpers) reads getPrefs()/getLang() at call time. Nothing passes
// lang/theme/prefs down through props or host interfaces.
let currentPrefs: Prefs | null = null;
const prefsListeners = new Set<() => void>();

export function getPrefs(): Prefs {
  if (!currentPrefs) currentPrefs = loadPrefs();
  return currentPrefs;
}

export function getLang(): Lang {
  return getPrefs().language;
}

export function setPrefs(next: Prefs): void {
  currentPrefs = next;
  savePrefs(next);
  for (const listener of prefsListeners) listener();
}

export function subscribePrefs(listener: () => void): () => void {
  prefsListeners.add(listener);
  return () => prefsListeners.delete(listener);
}
