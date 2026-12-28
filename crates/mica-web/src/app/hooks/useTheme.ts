// Appearance preferences applied to the document: resolved theme
// (system/light/dark), document language, editor typography CSS
// variables, and compact density. Extracted verbatim from the app
// layout; prefs state itself stays in the layout.
import { useCallback, useEffect, useState } from "react";
import type { Prefs } from "@/lib/prefs";

export type UseThemeOptions = {
  prefs: Prefs;
  setPrefs: (next: Prefs) => void;
};

export function useTheme(options: UseThemeOptions) {
  const { prefs, setPrefs } = options;
  const [resolvedTheme, setResolvedTheme] = useState<"light" | "dark">("light");
  const toggleTheme = useCallback(
    (next: "light" | "dark") => {
      setPrefs({ ...prefs, themeMode: next });
      setResolvedTheme(next);
      document.documentElement.dataset.theme = next;
      document.documentElement.classList.toggle("dark", next === "dark");
    },
    [prefs, setPrefs],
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

  return { resolvedTheme, toggleTheme };
}
