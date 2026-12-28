import { useVaultContext, useNavigationContext, useSessionContext } from "@/app/context";
import { usePreferences } from "@/app/preferences";
import { useToast } from "@/lib/toast";
import { useEffect, useMemo, useState } from "react";
import {
  Sliders,
  Sun,
  PenLine,
  Keyboard,
  Search,
  Folder,
  Info,
  RefreshCw,
  RotateCcw,
  Trash2,
  LogOut,
  HeartPulse,
  Paperclip,
  LayoutTemplate,
  AlertTriangle,
  ArrowLeft,
} from "lucide-react";
import { apiClient } from "@/lib/api";
import type { HistoryStatus, ResolvedConfig } from "@/lib/types";
import { tr } from "@/lib/i18n";
import {
  DEFAULT_PREFS,
  SHORTCUT_DEFS,
  bindingFromEvent,
  bindingText,
  sameBinding,
  type Prefs,
  type ShortcutBinding,
} from "@/lib/prefs";
import { formatDateTime, groupedTimeZones, systemTimeZone } from "@/lib/format";
import { cn } from "@/lib/utils";
import { errorMessage } from "@/lib/errorMessage";
import { ConfirmModal, Segmented, SettingSelect, Switch } from "@/components/ui";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Slider } from "@/components/ui/slider";
import { PillSkeleton, useDelayedSkeleton } from "@/components/LoadingSkeleton";
import { Button } from "@/components/ui/button";

const LINE_HEIGHTS = ["compact", "standard", "loose"] as const;

const TEXT_FONTS = [
  { value: "system-sans", zh: "系统无衬线", en: "System sans", groupZh: "无衬线", groupEn: "Sans", stack: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif' },
  { value: "rounded", zh: "圆体", en: "Rounded", groupZh: "无衬线", groupEn: "Sans", stack: 'ui-rounded, "SF Pro Rounded", system-ui, sans-serif' },
  { value: "serif", zh: "衬线", en: "Serif", groupZh: "衬线", groupEn: "Serif", stack: 'Georgia, "Songti SC", "SimSun", serif' },
  { value: "songti", zh: "宋体", en: "Songti / SimSun", groupZh: "衬线", groupEn: "Serif", stack: '"Songti SC", "STSong", "SimSun", serif' },
  { value: "kaiti", zh: "楷体", en: "Kaiti", groupZh: "衬线", groupEn: "Serif", stack: '"Kaiti SC", "STKaiti", "KaiTi", serif' },
];

const MONO_FONTS = [
  { value: "system-mono", zh: "系统等宽", en: "System mono", groupZh: "系统", groupEn: "System", stack: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' },
  { value: "menlo", zh: "Menlo", en: "Menlo", groupZh: "系统", groupEn: "System", stack: "Menlo, ui-monospace, monospace" },
  { value: "consolas", zh: "Consolas", en: "Consolas", groupZh: "系统", groupEn: "System", stack: "Consolas, ui-monospace, monospace" },
  { value: "jetbrains", zh: "JetBrains Mono", en: "JetBrains Mono", groupZh: "编程字体", groupEn: "Coding", stack: '"JetBrains Mono", ui-monospace, monospace' },
  { value: "fira", zh: "Fira Code", en: "Fira Code", groupZh: "编程字体", groupEn: "Coding", stack: '"Fira Code", ui-monospace, monospace' },
];

type Tab = "general" | "appearance" | "editor" | "shortcuts" | "index" | "files" | "about";

type VaultDraft = {
  vaultTimezone: string;
  vaultLocale: string;
  searchAliases: boolean;
  searchTags: boolean;
  searchAttachments: boolean;
  attachmentsDirectory: string;
  inboxDirectory: string;
  pasteImage: boolean;
  historyRemote: string;
  historyAutoPush: boolean;
  historyAutoCommit: boolean;
};

export function SettingsView() {
  const vault = useVaultContext();
  const navigation = useNavigationContext();
  const session = useSessionContext();
  const { indexStatus, reindexing, trashCount, healthCount } = vault;
  const { lang, prefs, setPrefs } = usePreferences();
  const auth = session.auth ?? { auth_enabled: false, authenticated: true };
  const onReindex = () => void vault.reindex();
  const onNavigate = navigation.navigate;
  const onRefresh = () => void vault.invalidateData();
  const onLogout = () => void session.logout();
  const onToast = useToast();
  const [tab, setTab] = useState<Tab>("general");
  const [mobileDetail, setMobileDetail] = useState(false);
  const [config, setConfig] = useState<ResolvedConfig | null>(null);
  const [draft, setDraft] = useState<VaultDraft>({
    vaultTimezone: "Asia/Shanghai",
    vaultLocale: "zh-CN",
    searchAliases: true,
    searchTags: true,
    searchAttachments: false,
    attachmentsDirectory: "Assets",
    inboxDirectory: "Inbox",
    pasteImage: true,
    historyRemote: "",
    historyAutoPush: false,
    historyAutoCommit: true,
  });
  const [historyStatus, setHistoryStatus] = useState<HistoryStatus | null>(null);
  const [historyLoading, setHistoryLoading] = useState(true);
  const showHistorySkeleton = useDelayedSkeleton(historyLoading && !historyStatus);
  const [historyInitializing, setHistoryInitializing] = useState(false);
  const [configError, setConfigError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [emptyTrashConfirm, setEmptyTrashConfirm] = useState(false);
  const [shortcutQuery, setShortcutQuery] = useState("");
  const [shortcutFilter, setShortcutFilter] = useState<"all" | "modified" | "unbound">("all");
  const [recordingId, setRecordingId] = useState<string | null>(null);
  const [recordingError, setRecordingError] = useState<string | null>(null);
  const [recordingConflict, setRecordingConflict] = useState<{ otherId: string; binding: ShortcutBinding } | null>(null);
  const [resetAllConfirm, setResetAllConfirm] = useState(false);

  const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

  useEffect(() => {
    let cancelled = false;
    void apiClient
      .config()
      .then((resolved) => {
        if (cancelled) return;
        setConfig(resolved);
        setDraft({
          vaultTimezone: resolved.timezone.value,
          vaultLocale: resolved.locale.value,
          searchAliases: resolved.search.aliases.value,
          searchTags: resolved.search.tags.value,
          searchAttachments: resolved.search.attachments.value,
          attachmentsDirectory: resolved.attachments.directory.value,
          inboxDirectory: resolved.inbox.directory.value,
          pasteImage: resolved.attachments.paste_image.value,
          historyRemote: resolved.history.remote.value ?? "",
          historyAutoPush: resolved.history.auto_push.value,
          historyAutoCommit: resolved.history.auto_commit.value,
        });
        setConfigError(null);
      })
      .catch(() => {
        if (!cancelled) setConfigError(tr(lang, "笔记库设置暂时读不到，请稍后重试。", "Vault settings are unavailable right now; try again later."));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const loadHistoryStatus = () => {
    setHistoryLoading(true);
    void apiClient
      .historyStatus()
      .then(setHistoryStatus)
      .catch(() => setHistoryStatus(null))
      .finally(() => setHistoryLoading(false));
  };

  useEffect(() => {
    loadHistoryStatus();
  }, []);

  useEffect(() => {
    if (!recordingId) return;
    const onKey = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        setRecordingId(null);
        setRecordingError(null);
        setRecordingConflict(null);
        return;
      }
      if (event.key === "Backspace" || event.key === "Delete") {
        updateShortcut(recordingId, null);
        setRecordingId(null);
        setRecordingError(null);
        setRecordingConflict(null);
        return;
      }
      const binding = bindingFromEvent(event);
      if (!binding) return;
      const def = SHORTCUT_DEFS.find((item) => item.id === recordingId);
      if (!def) return;
      if (!binding.mod && !binding.alt && binding.key.length === 1 && /^[a-z0-9]$/i.test(binding.key)) {
        setRecordingError(tr(lang, "字母快捷键需要搭配 Ctrl / ⌘ 或 Alt。", "Letter shortcuts need Ctrl / ⌘ or Alt."));
        return;
      }
      const other = SHORTCUT_DEFS.find(
        (item) => item.id !== recordingId && sameBinding(prefs.shortcuts[item.id], binding),
      );
      if (other) {
        setRecordingConflict({ otherId: other.id, binding });
        setRecordingError(
          tr(
            lang,
            `与「${lang === "zh" ? other.zh : other.en}」冲突。`,
            `Conflicts with “${other.en}”.`,
          ),
        );
        return;
      }
      updateShortcut(recordingId, binding);
      setRecordingId(null);
      setRecordingError(null);
      setRecordingConflict(null);
      onToast(tr(lang, "快捷键已更新", "Shortcut updated"), "success");
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [recordingId, prefs, lang, onToast]);

  function updatePref<K extends keyof Prefs>(key: K, value: Prefs[K]) {
    setPrefs({ ...prefs, [key]: value });
  }

  function updateShortcut(id: string, binding: ShortcutBinding | null) {
    setPrefs({ ...prefs, shortcuts: { ...prefs.shortcuts, [id]: binding } });
  }

  const dirtyKeys = useMemo(() => {
    if (!config) return [] as (keyof VaultDraft)[];
    const keys: (keyof VaultDraft)[] = [];
    if (draft.vaultTimezone !== config.timezone.value) keys.push("vaultTimezone");
    if (draft.vaultLocale !== config.locale.value) keys.push("vaultLocale");
    if (draft.searchAliases !== config.search.aliases.value) keys.push("searchAliases");
    if (draft.searchTags !== config.search.tags.value) keys.push("searchTags");
    if (draft.searchAttachments !== config.search.attachments.value) keys.push("searchAttachments");
    if (draft.attachmentsDirectory.trim() !== config.attachments.directory.value) keys.push("attachmentsDirectory");
    if (draft.inboxDirectory.trim() !== config.inbox.directory.value) keys.push("inboxDirectory");
    if (draft.pasteImage !== config.attachments.paste_image.value) keys.push("pasteImage");
    if (draft.historyRemote.trim() !== (config.history.remote.value ?? "")) keys.push("historyRemote");
    if (draft.historyAutoPush !== config.history.auto_push.value) keys.push("historyAutoPush");
    if (draft.historyAutoCommit !== config.history.auto_commit.value) keys.push("historyAutoCommit");
    return keys;
  }, [config, draft]);

  async function saveConfig() {
    if (!config || dirtyKeys.length === 0) return;
    setSaving(true);
    try {
      const patch: Record<string, unknown> = {};
      if (dirtyKeys.includes("vaultTimezone")) patch.timezone = draft.vaultTimezone;
      if (dirtyKeys.includes("vaultLocale")) patch.locale = draft.vaultLocale;
      if (
        dirtyKeys.includes("searchAliases") ||
        dirtyKeys.includes("searchTags") ||
        dirtyKeys.includes("searchAttachments")
      ) {
        patch.search = {
          ...(dirtyKeys.includes("searchAliases") ? { aliases: draft.searchAliases } : {}),
          ...(dirtyKeys.includes("searchTags") ? { tags: draft.searchTags } : {}),
          ...(dirtyKeys.includes("searchAttachments") ? { attachments: draft.searchAttachments } : {}),
        };
      }
      if (dirtyKeys.includes("attachmentsDirectory") || dirtyKeys.includes("pasteImage")) {
        patch.attachments = {
          ...(dirtyKeys.includes("attachmentsDirectory") ? { directory: draft.attachmentsDirectory.trim() } : {}),
          ...(dirtyKeys.includes("pasteImage") ? { paste_image: draft.pasteImage } : {}),
        };
      }
      if (dirtyKeys.includes("inboxDirectory")) {
        patch.inbox = { directory: draft.inboxDirectory.trim() };
      }
      if (
        dirtyKeys.includes("historyRemote") ||
        dirtyKeys.includes("historyAutoPush") ||
        dirtyKeys.includes("historyAutoCommit")
      ) {
        patch.history = {
          ...(dirtyKeys.includes("historyRemote") ? { remote: draft.historyRemote.trim() } : {}),
          ...(dirtyKeys.includes("historyAutoPush") ? { auto_push: draft.historyAutoPush } : {}),
          ...(dirtyKeys.includes("historyAutoCommit") ? { auto_commit: draft.historyAutoCommit } : {}),
        };
      }
      const resolved = await apiClient.patchConfig(patch);
      setConfig(resolved);
      setDraft({
        vaultTimezone: resolved.timezone.value,
        vaultLocale: resolved.locale.value,
        searchAliases: resolved.search.aliases.value,
        searchTags: resolved.search.tags.value,
        searchAttachments: resolved.search.attachments.value,
        attachmentsDirectory: resolved.attachments.directory.value,
          inboxDirectory: resolved.inbox.directory.value,
        pasteImage: resolved.attachments.paste_image.value,
        historyRemote: resolved.history.remote.value ?? "",
        historyAutoPush: resolved.history.auto_push.value,
        historyAutoCommit: resolved.history.auto_commit.value,
      });
      onToast(tr(lang, "设置已保存", "Settings saved"), "success");
    } catch (err) {
      onToast(errorMessage(err, "Save failed"), "error");
    } finally {
      setSaving(false);
    }
  }

  function sourceBadge(source: string | undefined) {
    if (!source || source === "default" || source === "file") return null;
    // Locked by the deployment: say so plainly, never name the
    // environment variable / config mechanism behind it.
    return <span className="src-tag rounded border border-[color:var(--border)] bg-secondary px-[5px] py-px [font-family:var(--mono-font-family)] text-[10px] font-medium whitespace-nowrap text-muted-foreground">{tr(lang, "部署锁定", "Locked by deployment")}</span>;
  }

  function overrideDisabled(source: string | undefined) {
    return source === "env" || source === "cli";
  }

  const tabs: { id: Tab; label: string; icon: React.ReactNode; section: "pref" | "vault" }[] = [
    { id: "general", label: tr(lang, "通用", "General"), icon: <Sliders className="size-4" />, section: "pref" },
    { id: "appearance", label: tr(lang, "外观", "Appearance"), icon: <Sun className="size-4" />, section: "pref" },
    { id: "editor", label: tr(lang, "编辑器", "Editor"), icon: <PenLine className="size-4" />, section: "pref" },
    { id: "shortcuts", label: tr(lang, "快捷键", "Shortcuts"), icon: <Keyboard className="size-4" />, section: "pref" },
    { id: "index", label: tr(lang, "搜索", "Search"), icon: <Search className="size-4" />, section: "vault" },
    { id: "files", label: tr(lang, "文件与存储", "Files & storage"), icon: <Folder className="size-4" />, section: "vault" },
    { id: "about", label: tr(lang, "关于", "About"), icon: <Info className="size-4" />, section: "vault" },
  ];

  const filteredShortcuts = SHORTCUT_DEFS.filter((def) => {
    const q = shortcutQuery.trim().toLowerCase();
    if (q && !`${def.zh} ${def.en} ${def.id}`.toLowerCase().includes(q)) return false;
    if (shortcutFilter === "modified") return !sameBinding(prefs.shortcuts[def.id], def.def);
    if (shortcutFilter === "unbound") return !prefs.shortcuts[def.id];
    return true;
  });
  const modifiedShortcutCount = SHORTCUT_DEFS.filter((def) => !sameBinding(prefs.shortcuts[def.id], def.def)).length;

  return (
    <div className={cn("settings-layout", mobileDetail && "detail")}>
      <nav className="settings-nav" aria-label={tr(lang, "设置分组", "Settings sections")}>
        <div className="settings-nav-label">{tr(lang, "偏好", "Preferences")}</div>
        {tabs.filter((item) => item.section === "pref").map((item) => (
          <button
            key={item.id}
            type="button"
            className={cn("settings-tab", tab === item.id && "active")}
            onClick={() => {
              setTab(item.id);
              setMobileDetail(true);
            }}
          >
            {item.icon}
            {item.label}
          </button>
        ))}
        <div className="settings-nav-label">{tr(lang, "笔记库", "Vault")}</div>
        {tabs.filter((item) => item.section === "vault").map((item) => (
          <button
            key={item.id}
            type="button"
            className={cn("settings-tab", tab === item.id && "active")}
            onClick={() => {
              setTab(item.id);
              setMobileDetail(true);
            }}
          >
            {item.icon}
            {item.label}
          </button>
        ))}
      </nav>

      <div className="settings-main">
        <button type="button" className="settings-back" onClick={() => setMobileDetail(false)}>
          <ArrowLeft className="size-3.5" /> {tr(lang, "设置", "Settings")}
        </button>
        <div className="settings-panels">
          {tab === "general" && (
            <section className="settings-panel">
              <h3 className="setting-group-title">{tr(lang, "通用", "General")}</h3>
              <h4 className="setting-subhead">{tr(lang, "启动与新建", "Startup & creation")}</h4>
              <SettingRow
                title={tr(lang, "启动时打开", "Open on startup")}
                desc={tr(lang, "打开 Mica 时先看到什么。", "What to show when Mica opens.")}
              >
                <Segmented
                  label={tr(lang, "启动时打开", "Open on startup")}
                  value={prefs.startup}
                  options={[
                    { value: "home", label: tr(lang, "主页", "Home") },
                    { value: "last", label: tr(lang, "上次笔记", "Last note") },
                    { value: "inbox", label: tr(lang, "收件箱", "Inbox") },
                  ]}
                  onChange={(value) => updatePref("startup", value)}
                />
              </SettingRow>
              <SettingRow
                title={tr(lang, "新建笔记位置", "New note location")}
                desc={tr(lang, "默认放在库根目录；改标题不会改文件名。", "Defaults to the vault root; renaming the title never changes the file name.")}
              >
                <Segmented
                  label={tr(lang, "新建笔记位置", "New note location")}
                  value={prefs.newNoteLocation}
                  options={[
                    { value: "root", label: tr(lang, "库根目录", "Vault root") },
                    { value: "current", label: tr(lang, "当前文件夹", "Current folder") },
                  ]}
                  onChange={(value) => updatePref("newNoteLocation", value)}
                />
              </SettingRow>
              <SettingRow
                title={tr(lang, "新建时选择模板", "Choose template when creating")}
                desc={tr(
                  lang,
                  "开启后新建笔记先选模板（空白默认）；关闭后直接新建空白笔记。",
                  "When on, creating a note opens template selection (blank by default); when off, create a blank note directly.",
                )}
              >
                <Switch
                  checked={prefs.newNoteTemplatePicker}
                  onChange={(value) => updatePref("newNoteTemplatePicker", value)}
                  label={tr(lang, "新建时选择模板", "Choose template when creating")}
                />
              </SettingRow>
              <SettingRow
                title={tr(lang, "捕获后打开编辑", "Open after capture")}
                desc={tr(lang, "快速捕获提交后直接打开那篇笔记继续写；关闭则留在收件箱列表。", "Open the captured note right away; otherwise stay in the inbox list.")}
              >
                <Switch
                  checked={prefs.captureOpen}
                  onChange={(value) => updatePref("captureOpen", value)}
                  label={tr(lang, "捕获后打开编辑", "Open after capture")}
                />
              </SettingRow>
              <h4 className="setting-subhead">{tr(lang, "语言与时间", "Language & time")}</h4>
              <SettingRow
                title={tr(lang, "界面语言", "Interface language")}
                desc={tr(lang, "中英双语，默认 English。界面文案与日期格式随语言切换，笔记内容不翻译。", "Chinese and English, English by default. Interface text and date formats switch; note content stays unchanged.")}
              >
                <Segmented
                  label={tr(lang, "界面语言", "Interface language")}
                  value={prefs.language}
                  options={[
                    { value: "en", label: "English" },
                    { value: "zh", label: "中文" },
                  ]}
                  onChange={(value) => updatePref("language", value)}
                />
              </SettingRow>
              <SettingRow
                title={tr(lang, "时区", "Time zone")}
                desc={tr(lang, `界面按你选的时区显示时间。当前：${prefs.timezone === "system" ? systemTimeZone() : prefs.timezone}。`, `Times are shown in the selected zone. Current: ${prefs.timezone === "system" ? systemTimeZone() : prefs.timezone}.`)}
              >
                <SettingSelect
                  searchable
                  searchPlaceholder={tr(lang, "搜索城市或时区…", "Search city or time zone…")}
                  emptyLabel={tr(lang, "没有匹配的时区", "No matching time zone")}
                  value={prefs.timezone}
                  onChange={(value) => updatePref("timezone", value)}
                  ariaLabel={tr(lang, "时区", "Time zone")}
                  options={[
                    { value: "system", label: tr(lang, `跟随系统（${systemTimeZone()}）`, `System (${systemTimeZone()})`), group: tr(lang, "常用", "Common") },
                    ...groupedTimeZones(lang),
                  ]}
                />
              </SettingRow>
              <SettingRow
                title={tr(lang, "日期显示", "Date display")}
                desc={tr(lang, "列表与属性区里用相对时间还是绝对日期。", "Show relative times or absolute dates in lists and properties.")}
              >
                <Segmented
                  label={tr(lang, "日期显示", "Date display")}
                  value={prefs.dateFormat}
                  options={[
                    { value: "relative", label: tr(lang, "相对时间", "Relative") },
                    { value: "absolute", label: tr(lang, "绝对日期", "Absolute") },
                  ]}
                  onChange={(value) => updatePref("dateFormat", value)}
                />
              </SettingRow>
              <h4 className="setting-subhead">{tr(lang, "删除", "Deletion")}</h4>
              <SettingRow
                title={tr(lang, "删除确认", "Delete confirmation")}
                desc={tr(lang, "彻底删除、清空回收站、清理孤儿附件永远两段确认，不提供关闭开关；移到回收站不确认，可随时恢复。", "Permanent deletion, emptying trash and cleaning orphan attachments always ask twice. Moving to trash can be undone.")}
              >
                <span className="setting-value text-[12.5px] text-muted-foreground">{tr(lang, "两段确认 · 不可关", "Two-step · always on")}</span>
              </SettingRow>
            </section>
          )}

          {tab === "appearance" && (
            <section className="settings-panel">
              <h3 className="setting-group-title">{tr(lang, "外观", "Appearance")}</h3>
              <h4 className="setting-subhead">{tr(lang, "主题", "Theme")}</h4>
              <SettingRow
                title={tr(lang, "主题", "Theme")}
                desc={tr(lang, "跟随系统时随操作系统外观切换；顶栏按钮可手动切换明暗。", "Follow the system appearance, or switch light and dark from the top bar.")}
              >
                <Segmented
                  label={tr(lang, "主题", "Theme")}
                  value={prefs.themeMode}
                  options={[
                    { value: "system", label: tr(lang, "跟随系统", "System") },
                    { value: "light", label: tr(lang, "浅色", "Light") },
                    { value: "dark", label: tr(lang, "深色", "Dark") },
                  ]}
                  onChange={(value) => updatePref("themeMode", value)}
                />
              </SettingRow>
              <h4 className="setting-subhead">{tr(lang, "布局", "Layout")}</h4>
              <SettingRow
                title={tr(lang, "紧凑侧边栏", "Compact sidebar")}
                desc={tr(lang, "文件树和导航行高收紧，适合长列表。", "Tighter rows in the tree and navigation for long lists.")}
              >
                <Switch checked={prefs.compact} onChange={(value) => updatePref("compact", value)} label={tr(lang, "紧凑侧边栏", "Compact sidebar")} />
              </SettingRow>
              <SettingRow
                title={tr(lang, "页面封面", "Page cover")}
                desc={tr(lang, "在笔记顶部显示封面图。", "Show the cover image at the top of a note.")}
              >
                <Switch checked={prefs.showCover} onChange={(value) => updatePref("showCover", value)} label={tr(lang, "页面封面", "Page cover")} />
              </SettingRow>
              <SettingRow
                title={tr(lang, "内容宽度", "Content width")}
                desc={tr(lang, "编辑区正文行宽；宽适合表格与代码多的笔记。", "Reading width in the editor; wide suits tables and code.")}
              >
                <Segmented
                  label={tr(lang, "内容宽度", "Content width")}
                  value={prefs.pageWidth}
                  options={[
                    { value: "narrow", label: tr(lang, "窄", "Narrow") },
                    { value: "standard", label: tr(lang, "标准", "Standard") },
                    { value: "wide", label: tr(lang, "宽", "Wide") },
                  ]}
                  onChange={(value) => updatePref("pageWidth", value)}
                />
              </SettingRow>
            </section>
          )}

          {tab === "editor" && (
            <section className="settings-panel">
              <h3 className="setting-group-title">{tr(lang, "编辑器", "Editor")}</h3>
              <h4 className="setting-subhead">{tr(lang, "字体与排版", "Typography")}</h4>
              <div className="ed-preview">
                <div className="ed-preview-bar">
                  <span>{tr(lang, "实时预览", "Live preview")}</span>
                  <span>{prefs.editorFont}px · {prefs.lineHeight}</span>
                </div>
                <div
                  key={`${prefs.editorFont}-${prefs.lineHeight}-${prefs.textFont}-${prefs.monoFont}`}
                  className="ed-preview-body swap"
                  style={{
                    fontSize: prefs.editorFont,
                    lineHeight: prefs.lineHeight === "compact" ? 1.55 : prefs.lineHeight === "loose" ? 1.9 : 1.72,
                  }}
                >
                  <p className="ed-t">{tr(lang, "把想法写下来，慢慢整理", "Write it down, shape it over time")}</p>
                  <p className="ed-p">{tr(lang, "好的排版让长文不累：字号、行高和字体一起决定阅读节奏。AaBb 123", "Good typography keeps long notes comfortable: size, line height and fonts set the rhythm. AaBb 123")}</p>
                  <p className="ed-code mono">const note = open("mica"); // preview</p>
                </div>
              </div>
              <SettingRow
                title={tr(lang, "普通文本字体", "Text font")}
                desc={tr(lang, "编辑区标题与正文。未安装的字体会自动回退到系统字体。", "Headings and body text. Missing fonts fall back to the system font.")}
              >
                <SettingSelect
                  searchable
                  searchPlaceholder={tr(lang, "搜索字体…", "Search fonts…")}
                  emptyLabel={tr(lang, "没有匹配的字体", "No matching font")}
                  value={prefs.textFont}
                  onChange={(value) => updatePref("textFont", value)}
                  ariaLabel={tr(lang, "普通文本字体", "Text font")}
                  options={TEXT_FONTS.map((font) => ({
                    value: font.value,
                    label: tr(lang, font.zh, font.en),
                    group: tr(lang, font.groupZh, font.groupEn),
                    hint: "Aa 永",
                    sampleStyle: { fontFamily: font.stack },
                  }))}
                />
              </SettingRow>
              <SettingRow
                title={tr(lang, "等宽字体", "Monospace font")}
                desc={tr(lang, "代码块、行内代码与 Markdown 源码。", "Code blocks, inline code and Markdown source.")}
              >
                <SettingSelect
                  searchable
                  searchPlaceholder={tr(lang, "搜索字体…", "Search fonts…")}
                  emptyLabel={tr(lang, "没有匹配的字体", "No matching font")}
                  value={prefs.monoFont}
                  onChange={(value) => updatePref("monoFont", value)}
                  ariaLabel={tr(lang, "等宽字体", "Monospace font")}
                  options={MONO_FONTS.map((font) => ({
                    value: font.value,
                    label: tr(lang, font.zh, font.en),
                    group: tr(lang, font.groupZh, font.groupEn),
                    hint: "Aa 0O1l",
                    sampleStyle: { fontFamily: font.stack },
                  }))}
                />
              </SettingRow>
              <SettingRow
                title={tr(lang, "字号", "Font size")}
                desc={tr(lang, "只影响正文，不放大侧边栏和属性区。", "Affects note text only, not the sidebar or properties.")}
              >
                <div className="font-slider">
                  <span className="fs-end" aria-hidden="true">A</span>
                  <Slider
                    value={[prefs.editorFont]}
                    min={14}
                    max={20}
                    step={0.5}
                    onValueChange={([value]) => updatePref("editorFont", value)}
                    aria-label={tr(lang, "字号", "Font size")}
                  />
                  <span className="fs-end large" aria-hidden="true">A</span>
                  <span key={prefs.editorFont} className="fs-readout fs-pop">{prefs.editorFont}px</span>
                </div>
              </SettingRow>
              <SettingRow
                title={tr(lang, "行高", "Line height")}
                desc={tr(lang, "正文行距，宽松更适合长文阅读。", "Body line spacing; loose is easier for long reading.")}
              >
                <div className="font-slider">
                  <Slider
                    value={[LINE_HEIGHTS.indexOf(prefs.lineHeight)]}
                    min={0}
                    max={2}
                    step={1}
                    onValueChange={([value]) => updatePref("lineHeight", LINE_HEIGHTS[value] ?? "standard")}
                    aria-label={tr(lang, "行高", "Line height")}
                  />
                  <span className="fs-readout">
                    {prefs.lineHeight === "compact"
                      ? tr(lang, "紧凑", "Compact")
                      : prefs.lineHeight === "loose"
                        ? tr(lang, "宽松", "Loose")
                        : tr(lang, "标准", "Standard")}
                  </span>
                </div>
              </SettingRow>
              <h4 className="setting-subhead">{tr(lang, "输入", "Input")}</h4>
              <SettingRow
                title={tr(lang, "双链补全", "Wiki-link completion")}
                desc={tr(lang, "输入 [[ 按标题与别名提示笔记，输入 ![[ 提示附件。", "Type [[ to suggest notes by title and alias; type ![[ to suggest attachments.")}
              >
                <Switch checked={prefs.wikiComplete} onChange={(value) => updatePref("wikiComplete", value)} label={tr(lang, "双链补全", "Wiki-link completion")} />
              </SettingRow>
              <SettingRow
                title={tr(lang, "Markdown 快捷输入", "Markdown shortcuts")}
                desc={tr(lang, "支持在块里直接输入 Markdown 标记。", "Type Markdown markers directly in blocks.")}
              >
                <Switch checked={prefs.mdShortcuts} onChange={(value) => updatePref("mdShortcuts", value)} label={tr(lang, "Markdown 快捷输入", "Markdown shortcuts")} />
              </SettingRow>
              <SettingRow
                title={tr(lang, "拼写检查", "Spell check")}
                desc={tr(lang, "用浏览器拼写检查标出疑似错字，中文内容建议关。", "Use browser spell check to flag possible typos; off is recommended for Chinese.")}
              >
                <Switch checked={prefs.spellcheck} onChange={(value) => updatePref("spellcheck", value)} label={tr(lang, "拼写检查", "Spell check")} />
              </SettingRow>
              <h4 className="setting-subhead">{tr(lang, "保存", "Saving")}</h4>
              <SettingRow title={tr(lang, "保存方式", "Saving")} desc={tr(lang, "编辑后自动保存，顶栏会显示保存状态；也可以按保存快捷键立即保存。笔记在别处被修改时会先提示，不会直接覆盖。", "Edits save automatically (the top bar shows the state); the save shortcut saves immediately. If the note changed elsewhere you are asked before anything is overwritten.")}>
                <span className="setting-value text-[12.5px] text-muted-foreground">{tr(lang, "自动保存 · 冲突提示", "Autosave · conflict warning")}</span>
              </SettingRow>
              <SettingRow
                title={tr(lang, "模板管理", "Templates")}
                desc={tr(lang, "新建笔记时可先选模板，模板在主导航「模板管理」里维护。", "Pick a template when creating a note; manage templates from the Templates page.")}
              >
                <Button variant="outline" type="button" className="btn btn-outline h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent" onClick={() => onNavigate("templates")}>
                  <LayoutTemplate className="size-3.5" /> {tr(lang, "打开模板管理", "Open templates")}
                </Button>
              </SettingRow>
            </section>
          )}

          {tab === "shortcuts" && (
            <section className="settings-panel">
              <h3 className="setting-group-title">{tr(lang, "快捷键", "Shortcuts")}</h3>
              <p className="sc-note">
                {tr(
                  lang,
                  "点任意键位，再按下新的组合键即可改绑，改完立即生效。主修饰键在 Mac 上是 ⌘，其他系统上是 Ctrl。按 Backspace 清除绑定。",
                  "Click a shortcut and press the new combination to rebind it; changes apply immediately. Use ⌘ on Mac and Ctrl elsewhere. Press Backspace to clear a binding.",
                )}
              </p>
              <div className="sc-tools">
                <div className="sc-search">
                  <Search className="size-3.5" />
                  <input
                    value={shortcutQuery}
                    onChange={(e) => setShortcutQuery(e.target.value)}
                    placeholder={tr(lang, "搜索命令或键位", "Search commands or keys")}
                  />
                </div>
                <Button variant="outline"
                  type="button"
                  className="btn btn-outline h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent"
                  disabled={modifiedShortcutCount === 0}
                  onClick={() => setResetAllConfirm(true)}
                >
                  <RotateCcw className="size-3.5" /> {tr(lang, "恢复全部默认", "Reset all")}
                </Button>
              </div>
              <div className="sc-filters">
                <Segmented
                  label={tr(lang, "筛选快捷键", "Filter shortcuts")}
                  value={shortcutFilter}
                  options={[
                    { value: "all", label: `${tr(lang, "全部", "All")} ${SHORTCUT_DEFS.length}` },
                    { value: "modified", label: `${tr(lang, "已修改", "Modified")} ${modifiedShortcutCount}` },
                    { value: "unbound", label: `${tr(lang, "未绑定", "Unbound")} ${SHORTCUT_DEFS.filter((d) => !prefs.shortcuts[d.id]).length}` },
                  ]}
                  onChange={setShortcutFilter}
                />
              </div>
              {recordingError && (
                <div className="sc-error">
                  <AlertTriangle className="size-3.5" />
                  <span>{recordingError}</span>
                  {recordingConflict && (
                    <Button variant="outline"
                      type="button"
                      className="btn btn-outline btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent h-[27px] px-2 text-xs"
                      onClick={() => {
                        if (!recordingId) return;
                        const binding = recordingConflict.binding;
                        setPrefs({
                          ...prefs,
                          shortcuts: {
                            ...prefs.shortcuts,
                            [recordingConflict.otherId]: null,
                            [recordingId]: binding,
                          },
                        });
                        setRecordingId(null);
                        setRecordingConflict(null);
                        setRecordingError(null);
                      }}
                    >
                      {tr(lang, "替换", "Replace")}
                    </Button>
                  )}
                </div>
              )}
              <div className="sc-list">
                {(["nav", "edit"] as const).map((group) => {
                  const groupDefs = filteredShortcuts.filter((def) => def.group === group);
                  if (!groupDefs.length) return null;
                  return (
                    <div key={group}>
                      <h4 className="setting-subhead">
                        {group === "nav" ? tr(lang, "导航", "Navigation") : tr(lang, "编辑与视图", "Edit & view")}
                      </h4>
                      {groupDefs.map((def) => {
                        const binding = prefs.shortcuts[def.id];
                        const recording = recordingId === def.id;
                        const modified = !sameBinding(binding, def.def);
                        return (
                          <div key={def.id} className="sc-row">
                            <div className="sc-row-main">
                              <div className="sc-name">
                                {lang === "zh" ? def.zh : def.en}
                                {modified && (
                                  <span className="sc-modified">{tr(lang, "已修改", "Modified")}</span>
                                )}
                              </div>
                              <div className="sc-desc">{lang === "zh" ? def.descZh : def.descEn}</div>
                            </div>
                            <div className="sc-row-actions">
                              {modified && (
                                <Button variant="ghost"
                                  type="button"
                                  className="btn btn-ghost btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)] h-[27px] px-2 text-xs"
                                  title={tr(lang, "恢复这一项的默认键位", "Restore this shortcut's default")}
                                  onClick={() => {
                                    updateShortcut(def.id, def.def);
                                    onToast(tr(lang, "已恢复默认", "Default restored"), "success");
                                  }}
                                >
                                  <RotateCcw className="size-3.5" /> {tr(lang, "恢复", "Restore")}
                                </Button>
                              )}
                              {binding && (
                                <Button variant="ghost"
                                  type="button"
                                  className="btn btn-ghost btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)] h-[27px] px-2 text-xs"
                                  title={tr(lang, "清除这一项的绑定", "Clear this binding")}
                                  onClick={() => updateShortcut(def.id, null)}
                                >
                                  {tr(lang, "清除", "Clear")}
                                </Button>
                              )}
                              <button
                                type="button"
                                className={cn("sc-bind", recording && "recording", !binding && "unbound")}
                                onClick={() => {
                                  setRecordingId(recording ? null : def.id);
                                  setRecordingError(null);
                                  setRecordingConflict(null);
                                }}
                              >
                                {recording
                                  ? tr(lang, "按下快捷键…", "Press keys…")
                                  : binding
                                    ? bindingText(binding, isMac)
                                    : tr(lang, "未绑定", "Unbound")}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
                {filteredShortcuts.length === 0 && (
                  <p className="muted-text text-[12.5px] text-muted-foreground">{tr(lang, "没有符合条件的快捷键。", "No shortcuts match.")}</p>
                )}
              </div>
              <ConfirmModal
                open={resetAllConfirm}
                title={tr(lang, "恢复全部默认快捷键？", "Reset all shortcuts?")}
                message={tr(
                  lang,
                  `已修改的 ${modifiedShortcutCount} 项会回到默认键位，自己绑定的组合会被清除。`,
                  `${modifiedShortcutCount} modified shortcut(s) return to their defaults; custom bindings are removed.`,
                )}
                confirmLabel={tr(lang, "恢复全部", "Reset all")}
                onClose={() => setResetAllConfirm(false)}
                onConfirm={() => {
                  setPrefs({ ...prefs, shortcuts: Object.fromEntries(SHORTCUT_DEFS.map((d) => [d.id, d.def])) });
                  setResetAllConfirm(false);
                  onToast(tr(lang, "快捷键已全部恢复默认", "All shortcuts reset"), "success");
                }}
              />
              <h4 className="setting-subhead">{tr(lang, "固定键位", "Fixed keys")}</h4>
              <div className="sc-fixed-row">
                <div>
                  <div className="sc-name">{tr(lang, "关闭浮层 / 退出编辑", "Close overlays / leave editing")}</div>
                  <div className="sc-desc">{tr(lang, "浮层、菜单与行内编辑都用它退出。", "Closes overlays, menus and inline editing.")}</div>
                </div>
                <kbd>Esc</kbd>
              </div>
              <div className="sc-fixed-row">
                <div>
                  <div className="sc-name">{tr(lang, "命令面板选择与打开", "Pick and open in the palette")}</div>
                  <div className="sc-desc">{tr(lang, "上下移动选中项，回车打开。", "Move with arrows, open with Enter.")}</div>
                </div>
                <span><kbd>↑</kbd> <kbd>↓</kbd> <kbd>Enter</kbd></span>
              </div>
            </section>
          )}

          {tab === "index" && (
            <section className="settings-panel">
              <h3 className="setting-group-title">{tr(lang, "搜索", "Search")}</h3>
              <h4 className="setting-subhead">{tr(lang, "搜索状态", "Search status")}</h4>
              <SettingRow
                title={tr(lang, "可搜索笔记", "Searchable notes")}
                desc={tr(lang, "文件变化会自动更新搜索；需要时可手动重建。", "File changes update search automatically; rebuild manually when needed.")}
              >
                <Badge variant="secondary" className={cn("badge inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-[3px] text-[11.5px] leading-none font-medium whitespace-nowrap text-secondary-foreground [&.green]:bg-[rgba(15,123,108,0.13)] [&.green]:text-[#0f7b6c] dark:[&.green]:text-[#4cc2ab] [&.amber]:bg-[rgba(245,158,11,0.15)] [&.amber]:text-[#b45309] dark:[&.amber]:text-[#fbbf24]", indexStatus?.needs_rebuild ? "amber" : "green")}>
                  {indexStatus
                    ? `${indexStatus.note_count} ${tr(lang, "篇", "notes")} · ${indexStatus.needs_rebuild ? tr(lang, "建议重新整理", "Refresh recommended") : tr(lang, "搜索就绪", "Ready")}`
                    : tr(lang, "状态未知", "Unavailable")}
                </Badge>
              </SettingRow>
              <SettingRow
                title={tr(lang, "重新整理搜索", "Refresh search")}
                desc={tr(lang, "重新整理全部笔记的搜索数据。不会修改笔记内容，整理时不影响阅读和编辑。", "Reorganizes search data for all notes without changing them. Reading and editing stay available meanwhile.")}
              >
                <Button variant="outline" type="button" className="btn btn-outline h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent" onClick={onReindex} disabled={reindexing}>
                  <RefreshCw className={cn("size-3.5", reindexing && "animate-spin")} />
                  {reindexing ? tr(lang, "整理中…", "Refreshing…") : tr(lang, "重新整理", "Refresh")}
                </Button>
              </SettingRow>
              {indexStatus && (
                <div className="index-times">
                  <span>{tr(lang, "上次整理", "Last refreshed")} {formatDateTime(indexStatus.last_rebuilt_at, prefs)}</span>
                  <span>{tr(lang, "耗时", "Duration")} {indexStatus.last_rebuild_duration_ms} ms</span>
                </div>
              )}
              <h4 className="setting-subhead">{tr(lang, "搜索范围", "Search scope")}</h4>
              <SettingRow
                title={tr(lang, "别名参与搜索", "Include aliases")}
                desc={tr(lang, "全文搜索也能按别名找到笔记。", "Find notes by alias in full-text search.")}
              >
                <div className="flex items-center gap-2">
                  {sourceBadge(config?.search.aliases.source)}
                  <Switch
                    checked={draft.searchAliases}
                    disabled={!config || overrideDisabled(config.search.aliases.source)}
                    onChange={(value) => setDraft({ ...draft, searchAliases: value })}
                    label={tr(lang, "别名参与搜索", "Include aliases")}
                  />
                </div>
              </SettingRow>
              <SettingRow
                title={tr(lang, "标签参与搜索", "Include tags")}
                desc={tr(lang, "全文搜索同时查找标签；#标签 搜索不受此开关影响，始终只搜标签。", "Full-text search also matches tags. #tag search is unaffected and always searches tags only.")}
              >
                <div className="flex items-center gap-2">
                  {sourceBadge(config?.search.tags.source)}
                  <Switch
                    checked={draft.searchTags}
                    disabled={!config || overrideDisabled(config.search.tags.source)}
                    onChange={(value) => setDraft({ ...draft, searchTags: value })}
                    label={tr(lang, "标签参与搜索", "Include tags")}
                  />
                </div>
              </SettingRow>
              <SettingRow
                title={tr(lang, "纯文本附件参与搜索", "Search plain-text attachments")}
                desc={tr(
                  lang,
                  "搜索时同时查找附件目录中的纯文本文件（txt、csv、json、log、md 等，单文件不超过 1 MB）；暂不解析 PDF 或 Office 文档。",
                  "Also search plain-text files in the attachments folder (txt, csv, json, log, md and similar, up to 1 MB per file). PDF and Office documents are not parsed.",
                )}
              >
                <div className="flex items-center gap-2">
                  {sourceBadge(config?.search.attachments.source)}
                  <Switch
                    checked={draft.searchAttachments}
                    disabled={!config || overrideDisabled(config.search.attachments.source)}
                    onChange={(value) => setDraft({ ...draft, searchAttachments: value })}
                    label={tr(lang, "纯文本附件参与搜索", "Search plain-text attachments")}
                  />
                </div>
              </SettingRow>
            </section>
          )}

          {tab === "files" && (
            <section className="settings-panel">
              <h3 className="setting-group-title">{tr(lang, "文件与存储", "Files & storage")}</h3>
              <h4 className="setting-subhead">{tr(lang, "存储", "Storage")}</h4>
              <SettingRow
                title={tr(lang, "笔记格式", "Note format")}
                desc={tr(lang, "笔记是普通 Markdown 文件，标题、别名、标签都记在文件里。复制整个文件夹即可带走全部笔记。", "Notes are plain Markdown files. Titles, aliases and tags live in the files; copy the folder to take everything with you.")}
              >
                <span className="setting-value text-[12.5px] text-muted-foreground">Markdown</span>
              </SettingRow>
              <h4 className="setting-subhead">{tr(lang, "库维护", "Maintenance")}</h4>
              <SettingRow
                title={tr(lang, "库健康", "Vault health")}
                desc={tr(lang, "死链、孤儿、缺失附件与解析错误集中查看。", "Review broken links, orphans, missing attachments and parse errors in one place.")}
              >
                <Button variant="outline" type="button" className="btn btn-outline h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent" onClick={() => onNavigate("health")}>
                  <HeartPulse className="size-3.5" /> {tr(lang, "打开库健康", "Open vault health")}
                  {healthCount > 0 ? ` (${healthCount})` : ""}
                </Button>
              </SettingRow>
              <h4 className="setting-subhead">{tr(lang, "库语义", "Vault semantics")}</h4>
              <SettingRow
                title={tr(lang, "库时区", "Vault time zone")}
                desc={tr(lang, "决定模板日期、星期与收件箱命名，所有设备与命令行共用同一口径；只影响日期语义，不改变时间的本机显示。", "Defines template dates, weekdays and inbox naming across devices and the CLI; it does not change local display of timestamps.")}
              >
                <div className="flex items-center gap-2">
                  {sourceBadge(config?.timezone.source)}
                  <SettingSelect
                    searchable
                    searchPlaceholder={tr(lang, "搜索城市或时区…", "Search city or time zone…")}
                    emptyLabel={tr(lang, "没有匹配的时区", "No matching time zone")}
                    value={draft.vaultTimezone}
                    disabled={!config || overrideDisabled(config.timezone.source)}
                    onChange={(value) => setDraft({ ...draft, vaultTimezone: value })}
                    ariaLabel={tr(lang, "库时区", "Vault time zone")}
                    options={groupedTimeZones(lang)}
                  />
                </div>
              </SettingRow>
              <SettingRow
                title={tr(lang, "库语言", "Vault language")}
                desc={tr(lang, "模板里星期等文字的语言，跟着笔记库走；界面语言在「通用」里单独选，只影响这台设备。", "Language for weekday text in templates; travels with the vault. Interface language is separate, under General.")}
              >
                <div className="flex items-center gap-2">
                  {sourceBadge(config?.locale.source)}
                  <Segmented
                    label={tr(lang, "库语言", "Vault language")}
                    value={draft.vaultLocale}
                    options={[
                      { value: "zh-CN", label: "中文" },
                      { value: "en", label: "English" },
                    ]}
                    disabled={!config || overrideDisabled(config.locale.source)}
                    onChange={(value) => setDraft({ ...draft, vaultLocale: value })}
                  />
                </div>
              </SettingRow>
              <h4 className="setting-subhead">{tr(lang, "附件", "Attachments")}</h4>
              <SettingRow
                title={tr(lang, "附件目录", "Attachment folder")}
                desc={tr(lang, "新附件存到这里。改目录只影响之后的新附件，已有附件留在原地。", "New attachments are stored here. Changing this only affects future uploads.")}
              >
                <div className="flex items-center gap-2">
                  {sourceBadge(config?.attachments.directory.source)}
                  <Input
                    className="setting-input mono h-8! w-full rounded-[7px] border-[color:var(--border-strong)] bg-background px-[9px] py-0 text-[13px] text-foreground shadow-none outline-none md:text-[13px] dark:bg-background focus-visible:border-[color:var(--link)] focus-visible:shadow-[0_0_0_3px_var(--ring)] focus-visible:ring-0 disabled:bg-muted disabled:opacity-55"
                    value={draft.attachmentsDirectory}
                    disabled={!config || overrideDisabled(config.attachments.directory.source)}
                    onChange={(e) => setDraft({ ...draft, attachmentsDirectory: e.target.value })}
                    placeholder="Assets"
                    aria-label={tr(lang, "附件目录", "Attachment folder")}
                    spellCheck={false}
                  />
                </div>
              </SettingRow>
              <SettingRow
                title={tr(lang, "收件箱目录", "Inbox folder")}
                desc={tr(lang, "快速捕获的新笔记存到这里。改目录只影响之后的新捕获，已有笔记留在原地。", "Quick captures are stored here. Changing this only affects future captures.")}
              >
                <div className="flex items-center gap-2">
                  {sourceBadge(config?.inbox.directory.source)}
                  <Input
                    className="setting-input mono h-8! w-full rounded-[7px] border-[color:var(--border-strong)] bg-background px-[9px] py-0 text-[13px] text-foreground shadow-none outline-none md:text-[13px] dark:bg-background focus-visible:border-[color:var(--link)] focus-visible:shadow-[0_0_0_3px_var(--ring)] focus-visible:ring-0 disabled:bg-muted disabled:opacity-55"
                    value={draft.inboxDirectory}
                    disabled={!config || overrideDisabled(config.inbox.directory.source)}
                    onChange={(e) => setDraft({ ...draft, inboxDirectory: e.target.value })}
                    placeholder="Inbox"
                    aria-label={tr(lang, "收件箱目录", "Inbox folder")}
                    spellCheck={false}
                  />
                </div>
              </SettingRow>
              <SettingRow
                title={tr(lang, "模板目录", "Templates folder")}
                desc={tr(lang, "模板由 Mica 统一管理，在「模板管理」里新建和编辑，不用操心存放位置。", "Templates are managed by Mica — create and edit them on the Templates page.")}
              >
                <Input
                  className="setting-input mono h-8! w-full rounded-[7px] border-[color:var(--border-strong)] bg-background px-[9px] py-0 text-[13px] text-foreground shadow-none outline-none md:text-[13px] dark:bg-background focus-visible:border-[color:var(--link)] focus-visible:shadow-[0_0_0_3px_var(--ring)] focus-visible:ring-0 disabled:bg-muted disabled:opacity-55"
                  value={tr(lang, "由 Mica 管理", "Managed by Mica")}
                  disabled
                  aria-label={tr(lang, "模板目录", "Templates folder")}
                  spellCheck={false}
                />
              </SettingRow>
              <SettingRow
                title={tr(lang, "粘贴图片自动保存", "Auto-save pasted images")}
                desc={tr(lang, "粘贴或拖入图片时自动保存并插入正文；手动上传的附件保留原文件名，同名自动加后缀。", "Pasted images are saved automatically; manual uploads keep their names and collisions get a suffix.")}
              >
                <div className="flex items-center gap-2">
                  {sourceBadge(config?.attachments.paste_image.source)}
                  <Switch
                    checked={draft.pasteImage}
                    disabled={!config || overrideDisabled(config.attachments.paste_image.source)}
                    onChange={(value) => setDraft({ ...draft, pasteImage: value })}
                    label={tr(lang, "粘贴图片自动保存", "Auto-save pasted images")}
                  />
                </div>
              </SettingRow>
              <SettingRow
                title={tr(lang, "附件管理", "Attachment manager")}
                desc={tr(lang, "全库附件列表、引用关系、孤儿附件清理；孤儿只手动清理，不自动删除。", "Browse attachments, references and orphan cleanup. Orphans are only removed manually.")}
              >
                <Button variant="outline" type="button" className="btn btn-outline h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent" onClick={() => onNavigate("attachments")}>
                  <Paperclip className="size-3.5" /> {tr(lang, "打开附件管理", "Open attachments")}
                </Button>
              </SettingRow>
              <h4 className="setting-subhead">{tr(lang, "版本历史", "Version history")}</h4>
              <SettingRow
                title={tr(lang, "版本历史状态", "History status")}
                desc={
                  historyStatus?.enabled
                    ? tr(lang, "版本历史已开启，笔记的旧版本可随时查看和恢复。", "Version history is enabled; older note versions can be viewed and restored anytime.")
                    : historyStatus && !historyStatus.git_available
                      ? tr(lang, "当前环境不支持版本历史，无法开启。", "Version history is not supported in this environment.")
                      : tr(lang, "开启后会记录之后的每个版本，可随时查看和恢复。", "Once enabled, later versions are recorded and can be viewed or restored anytime.")
                }
              >
                <div className="flex items-center gap-2 flex-wrap justify-end">
                  {showHistorySkeleton ? (
                    <PillSkeleton />
                  ) : (
                    <Badge variant="secondary" className={cn("badge inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-[3px] text-[11.5px] leading-none font-medium whitespace-nowrap text-secondary-foreground [&.green]:bg-[rgba(15,123,108,0.13)] [&.green]:text-[#0f7b6c] dark:[&.green]:text-[#4cc2ab] [&.amber]:bg-[rgba(245,158,11,0.15)] [&.amber]:text-[#b45309] dark:[&.amber]:text-[#fbbf24]", historyStatus?.enabled ? "green" : "amber")}>
                      {historyLoading
                        ? tr(lang, "检查中…", "Checking…")
                        : historyStatus?.enabled
                          ? tr(lang, "已开启", "Enabled")
                          : tr(lang, "未开启", "Disabled")}
                    </Badge>
                  )}
                  {!historyStatus?.enabled && (
                    <Button variant="default"
                      type="button"
                      className="btn btn-primary h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto bg-primary text-primary-foreground shadow-[var(--shadow-sm)] hover:opacity-[0.88]"
                      disabled={historyLoading || historyInitializing || historyStatus?.git_available === false}
                      onClick={() => {
                        setHistoryInitializing(true);
                        void apiClient
                          .historyInit()
                          .then((next) => {
                            setHistoryStatus(next);
                            onRefresh();
                            onToast(tr(lang, "版本历史已开启", "Version history enabled"), "success");
                          })
                          .catch((err) => onToast(errorMessage(err, "Could not enable version history"), "error"))
                          .finally(() => setHistoryInitializing(false));
                      }}
                    >
                      {historyInitializing
                        ? tr(lang, "正在开启…", "Enabling…")
                        : tr(lang, "开启版本历史", "Enable version history")}
                    </Button>
                  )}
                </div>
              </SettingRow>
              {historyStatus?.enabled && (
                <div className="history-settings-status">
                  <span>
                    {tr(lang, "最近记录", "Latest version")}：
                    {historyStatus.last_auto_commit_at
                      ? formatDateTime(historyStatus.last_auto_commit_at, prefs)
                      : tr(lang, "尚无记录", "Not yet")}
                  </span>
                  <span>{tr(lang, "未记录修改", "Unrecorded changes")}：{historyStatus.dirty_files}</span>
                  {historyStatus.last_push_error && (
                    <span className="text-[var(--destructive)]">
                      {tr(lang, "上次远端备份失败，本地版本不受影响。", "The last remote backup failed; local versions are unaffected.")}
                    </span>
                  )}
                  {(historyStatus.warnings ?? []).length > 0 && (
                    <span className="text-[#b45309]">
                      <AlertTriangle className="size-3 inline" />{" "}
                      {tr(lang, "版本历史有需要注意的状态，请检查备份设置。", "Version history needs attention; check the backup settings.")}
                    </span>
                  )}
                </div>
              )}
              <SettingRow
                title={tr(lang, "自动记版本", "Automatic versions")}
                desc={tr(lang, "开启后，停止编辑约 5 分钟会自动记一个版本；关闭后只在恢复旧版本前自动记录。", "When on, a version is recorded about 5 minutes after edits pause; when off, only pre-restore snapshots are recorded.")}
              >
                <div className="flex items-center gap-2">
                  {sourceBadge(config?.history.auto_commit.source)}
                  <Switch
                    checked={draft.historyAutoCommit}
                    disabled={!config || overrideDisabled(config.history.auto_commit.source)}
                    onChange={(value) => setDraft({ ...draft, historyAutoCommit: value })}
                    label={tr(lang, "自动记版本", "Automatic versions")}
                  />
                </div>
              </SettingRow>
              <SettingRow
                title={tr(lang, "远端备份地址", "Remote backup address")}
                desc={tr(lang, "可选。填写远端备份地址后，可开启自动备份；留空则只保留本地版本历史。", "Optional remote backup address. Leave blank to keep local history only.")}
              >
                <div className="flex items-center gap-2">
                  {sourceBadge(config?.history.remote.source)}
                  <Input
                    className="setting-input mono h-8! w-full rounded-[7px] border-[color:var(--border-strong)] bg-background px-[9px] py-0 text-[13px] text-foreground shadow-none outline-none md:text-[13px] dark:bg-background focus-visible:border-[color:var(--link)] focus-visible:shadow-[0_0_0_3px_var(--ring)] focus-visible:ring-0 disabled:bg-muted disabled:opacity-55"
                    value={draft.historyRemote}
                    disabled={!config || overrideDisabled(config.history.remote.source)}
                    onChange={(e) => setDraft({ ...draft, historyRemote: e.target.value })}
                    placeholder={tr(lang, "远端备份地址", "Remote backup address")}
                    aria-label={tr(lang, "远端备份地址", "Remote backup address")}
                    spellCheck={false}
                  />
                </div>
              </SettingRow>
              <SettingRow
                title={tr(lang, "自动备份", "Automatic backup")}
                desc={tr(lang, "默认关闭。开启后每个新版本会自动备份到远端；备份失败不会影响本地记录，并会在状态中提示。", "Off by default. When on, each new version is backed up remotely; backup failures never affect local history and are reported in status.")}
              >
                <div className="flex items-center gap-2">
                  {sourceBadge(config?.history.auto_push.source)}
                  <Switch
                    checked={draft.historyAutoPush}
                    disabled={!config || overrideDisabled(config.history.auto_push.source)}
                    onChange={(value) => setDraft({ ...draft, historyAutoPush: value })}
                    label={tr(lang, "自动备份", "Automatic backup")}
                  />
                </div>
              </SettingRow>
              <h4 className="setting-subhead">{tr(lang, "账号", "Account")}</h4>
              <SettingRow
                title={tr(lang, "用户名", "Username")}
                desc={tr(lang, "登录时用的名字。", "The name used to sign in.")}
              >
                <Input className="setting-input h-8! w-full rounded-[7px] border-[color:var(--border-strong)] bg-background px-[9px] py-0 text-[13px] text-foreground shadow-none outline-none md:text-[13px] dark:bg-background focus-visible:border-[color:var(--link)] focus-visible:shadow-[0_0_0_3px_var(--ring)] focus-visible:ring-0 disabled:bg-muted disabled:opacity-55" value={auth.username ?? ""} readOnly aria-label={tr(lang, "用户名", "Username")} />
              </SettingRow>
              <SettingRow
                title={tr(lang, "昵称", "Nickname")}
                desc={tr(lang, "界面上显示的名字：主页问候、侧栏用户行都用它。", "Shown in the home greeting and the sidebar account row.")}
              >
                <Input className="setting-input h-8! w-full rounded-[7px] border-[color:var(--border-strong)] bg-background px-[9px] py-0 text-[13px] text-foreground shadow-none outline-none md:text-[13px] dark:bg-background focus-visible:border-[color:var(--link)] focus-visible:shadow-[0_0_0_3px_var(--ring)] focus-visible:ring-0 disabled:bg-muted disabled:opacity-55" value={auth.nickname ?? ""} readOnly aria-label={tr(lang, "昵称", "Nickname")} />
              </SettingRow>
              <SettingRow
                title={tr(lang, "登录状态", "Sign-in")}
                desc={tr(lang, "登出后需要重新登录才能继续使用。", "After signing out you will need to sign in again.")}
              >
                <Button variant="outline" type="button" className="btn btn-outline h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent" onClick={onLogout}>
                  <LogOut className="size-3.5" /> {tr(lang, "登出", "Sign out")}
                </Button>
              </SettingRow>
              <h4 className="setting-subhead">{tr(lang, "回收站", "Trash")}</h4>
              <SettingRow
                title={tr(lang, "清空回收站", "Empty trash")}
                desc={tr(lang, "回收站不会自动清理；清空后里面的笔记无法恢复。", "Trash is never cleaned automatically; emptying it is permanent.")}
              >
                <Button variant="outline" type="button" className="btn btn-danger h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:rgba(224,62,62,0.4)] bg-card text-destructive shadow-none hover:bg-[rgba(224,62,62,0.08)] hover:text-destructive" disabled={trashCount === 0} onClick={() => setEmptyTrashConfirm(true)}>
                  <Trash2 className="size-3.5" /> {tr(lang, "清空回收站", "Empty trash")}
                  {trashCount > 0 ? ` (${trashCount})` : ""}
                </Button>
              </SettingRow>
            </section>
          )}

          {tab === "about" && (
            <section className="settings-panel">
              <h3 className="setting-group-title">{tr(lang, "关于", "About")}</h3>
              <h4 className="setting-subhead">{tr(lang, "关于 Mica", "About Mica")}</h4>
              <SettingRow
                title={tr(lang, "版本", "Version")}
                desc={tr(lang, "为一个人准备的笔记：文件就是普通 Markdown，随时能带走。", "A note-taking space for one person: plain Markdown files you can take anywhere.")}
              >
                <span className="setting-value text-[12.5px] text-muted-foreground">Mica {__MICA_VERSION__} · {tr(lang, "单用户版", "Single-user")}</span>
              </SettingRow>
              <SettingRow
                title={tr(lang, "数据归属", "Your data")}
                desc={tr(lang, "单用户、单仓库：没有分享、多用户或仓库切换，也没有云端副本；备份就是备份整个笔记文件夹。", "Single user, single vault: no sharing, multi-user or cloud copy. Back up by copying the whole notes folder.")}
              >
                <span className="setting-value text-[12.5px] text-muted-foreground">{tr(lang, "本地文件", "Local files")}</span>
              </SettingRow>
              <h4 className="setting-subhead">{tr(lang, "偏好", "Preferences")}</h4>
              <SettingRow
                title={tr(lang, "恢复默认偏好", "Reset preferences")}
                desc={tr(lang, "把通用、外观、编辑器等本机偏好恢复默认；笔记与笔记库设置都不动。", "Resets local preferences for general, appearance and editor. Notes and vault settings stay untouched.")}
              >
                <Button variant="outline"
                  type="button"
                  className="btn btn-outline h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent"
                  onClick={() => {
                    setPrefs(structuredClone(DEFAULT_PREFS));
                    onToast(tr(lang, "偏好已恢复默认", "Preferences reset"), "success");
                  }}
                >
                  <RotateCcw className="size-3.5" /> {tr(lang, "恢复默认", "Reset")}
                </Button>
              </SettingRow>
            </section>
          )}

          {configError && (tab === "index" || tab === "files") && (
            <div className="settings-error">
              <AlertTriangle className="size-4" /> {configError}
            </div>
          )}
        </div>

        {(tab === "index" || tab === "files") && (
          <div className="vault-savebar">
            <span className="vs-txt">
              {dirtyKeys.length === 0
                ? tr(lang, "没有未保存的笔记库设置", "No unsaved vault settings")
                : tr(lang, `有 ${dirtyKeys.length} 项未保存`, `${dirtyKeys.length} change(s) pending`)}
            </span>
            <Button variant="outline"
              type="button"
              className="btn btn-outline h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent"
              disabled={dirtyKeys.length === 0 || saving}
              onClick={() => {
                if (!config) return;
                setDraft({
                  vaultTimezone: config.timezone.value,
                  vaultLocale: config.locale.value,
                  searchAliases: config.search.aliases.value,
                  searchTags: config.search.tags.value,
                  searchAttachments: config.search.attachments.value,
                  attachmentsDirectory: config.attachments.directory.value,
                  inboxDirectory: config.inbox.directory.value,
                  pasteImage: config.attachments.paste_image.value,
                  historyRemote: config.history.remote.value ?? "",
                  historyAutoPush: config.history.auto_push.value,
                  historyAutoCommit: config.history.auto_commit.value,
                });
              }}
            >
              {tr(lang, "还原", "Reset")}
            </Button>
            <Button variant="default" type="button" className="btn btn-primary h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto bg-primary text-primary-foreground shadow-[var(--shadow-sm)] hover:opacity-[0.88]" disabled={dirtyKeys.length === 0 || saving} onClick={() => void saveConfig()}>
              {saving ? tr(lang, "保存中…", "Saving…") : tr(lang, "保存", "Save")}
            </Button>
          </div>
        )}
      </div>

      <ConfirmModal
        open={emptyTrashConfirm}
        title={tr(lang, "清空回收站", "Empty trash")}
        message={tr(lang, "清空后无法恢复。确定要彻底删除回收站里的全部内容吗？", "This cannot be undone. Permanently delete everything in the trash?")}
        confirmLabel={tr(lang, "彻底删除", "Delete permanently")}
        danger
        onClose={() => setEmptyTrashConfirm(false)}
        onConfirm={() => {
          void apiClient
            .emptyTrash()
            .then(() => {
              onToast(tr(lang, "回收站已清空", "Trash emptied"), "success");
              onRefresh();
            })
            .catch((err) => onToast(errorMessage(err, "Failed to empty trash"), "error"));
        }}
      />
    </div>
  );
}

function SettingRow({
  title,
  desc,
  children,
}: {
  title: React.ReactNode;
  desc: string;
  children: React.ReactNode;
}) {
  return (
    <div className="setting-row">
      <div>
        <h3>{title}</h3>
        <p>{desc}</p>
      </div>
      <div className="setting-control">{children}</div>
    </div>
  );
}
