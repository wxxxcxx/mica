// Preferences provider: language, theme and every other ambient
// preference live here, above the whole app (boot and login
// included). Components consume them with usePreferences /
// useTranslation / useThemePreference; they are never passed as
// props. The backing store is lib/prefs.ts so non-React code can
// read the same values at call time.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { getPrefs, setPrefs as setPrefsStore, subscribePrefs, type Prefs } from "@/lib/prefs";
import { tr, type Lang } from "@/lib/i18n";

export type ResolvedTheme = "light" | "dark";

export type PreferencesValue = {
  prefs: Prefs;
  setPrefs: (next: Prefs) => void;
  lang: Lang;
  /** Translate with the current language: t("中文", "English"). */
  t: (zh: string, en: string) => string;
  resolvedTheme: ResolvedTheme;
  toggleTheme: (next: ResolvedTheme) => void;
};

const PreferencesContext = createContext<PreferencesValue | null>(null);

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const prefs = useSyncExternalStore(subscribePrefs, getPrefs, getPrefs);
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>("light");

  const setPrefs = useCallback((next: Prefs) => setPrefsStore(next), []);

  const toggleTheme = useCallback(
    (next: ResolvedTheme) => {
      setPrefsStore({ ...getPrefs(), themeMode: next });
      setResolvedTheme(next);
      document.documentElement.dataset.theme = next;
      document.documentElement.classList.toggle("dark", next === "dark");
    },
    [],
  );

  useEffect(() => {
    document.documentElement.lang = prefs.language === "zh" ? "zh-CN" : "en";
  }, [prefs.language]);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const theme = prefs.themeMode === "system" ? (media.matches ? "dark" : "light") : prefs.themeMode;
      setResolvedTheme(theme);
      document.documentElement.dataset.theme = theme;
      document.documentElement.classList.toggle("dark", theme === "dark");
    };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [prefs.themeMode]);

  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--editor-font", `${prefs.editorFont}px`);
    root.style.setProperty(
      "--editor-line-height",
      prefs.lineHeight === "compact" ? "1.55" : prefs.lineHeight === "loose" ? "1.9" : "1.72",
    );
    root.style.setProperty(
      "--editor-font-family",
      prefs.textFont === "serif"
        ? 'Georgia, "Songti SC", "SimSun", serif'
        : prefs.textFont === "songti"
          ? '"Songti SC", "STSong", "SimSun", serif'
          : prefs.textFont === "kaiti"
            ? '"Kaiti SC", "STKaiti", "KaiTi", serif'
            : prefs.textFont === "rounded"
              ? 'ui-rounded, "SF Pro Rounded", system-ui, sans-serif'
              : '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
    );
    root.style.setProperty(
      "--mono-font-family",
      prefs.monoFont === "jetbrains"
        ? '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace'
        : prefs.monoFont === "fira"
          ? '"Fira Code", ui-monospace, SFMono-Regular, Menlo, monospace'
          : prefs.monoFont === "menlo"
            ? 'Menlo, ui-monospace, SFMono-Regular, monospace'
            : prefs.monoFont === "consolas"
              ? 'Consolas, ui-monospace, SFMono-Regular, monospace'
              : 'ui-monospace, SFMono-Regular, Menlo, Consolas, "PingFang SC", monospace',
    );
    document.body.classList.toggle("compact", prefs.compact);
  }, [prefs.editorFont, prefs.lineHeight, prefs.textFont, prefs.monoFont, prefs.compact]);

  const value = useMemo<PreferencesValue>(
    () => ({
      prefs,
      setPrefs,
      lang: prefs.language,
      t: (zh, en) => tr(prefs.language, zh, en),
      resolvedTheme,
      toggleTheme,
    }),
    [prefs, setPrefs, resolvedTheme, toggleTheme],
  );

  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>;
}

export function usePreferences(): PreferencesValue {
  const value = useContext(PreferencesContext);
  if (!value) throw new Error("usePreferences must be used within PreferencesProvider");
  return value;
}

/** Language only: const { lang, t } = useTranslation(). */
export function useTranslation(): { lang: Lang; t: (zh: string, en: string) => string } {
  const { lang, t } = usePreferences();
  return { lang, t };
}

/** Theme only: resolved light/dark plus the toggle. */
export function useThemePreference(): {
  resolvedTheme: ResolvedTheme;
  toggleTheme: (next: ResolvedTheme) => void;
} {
  const { resolvedTheme, toggleTheme } = usePreferences();
  return { resolvedTheme, toggleTheme };
}
