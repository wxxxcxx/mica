// Global keyboard shortcuts. The effect deliberately has no
// dependency array: it re-registers every render so the handler
// always closes over current shell state, exactly as it did inline
// in the app layout.
import { useEffect, type Dispatch, type SetStateAction } from "react";
import { tr, type Lang } from "@/lib/i18n";
import { matchesShortcut, type Prefs } from "@/lib/prefs";
import type { NoteDetail } from "@/lib/types";
import type { ViewName } from "@/components/Sidebar";

export type UseGlobalShortcutsOptions = {
  prefs: Prefs;
  lang: Lang;
  view: ViewName;
  note: NoteDetail | null;
  searchQuery: string;
  paletteOpen: boolean;
  setPaletteOpen: Dispatch<SetStateAction<boolean>>;
  setSearchAutoFocus: Dispatch<SetStateAction<boolean>>;
  setRightOpen: Dispatch<SetStateAction<boolean>>;
  setSidebarOpen: Dispatch<SetStateAction<boolean>>;
  focusMode: boolean;
  resolvedTheme: "light" | "dark";
  openSearch: (seed?: string) => void;
  navigate: (view: ViewName, options?: { replace?: boolean; query?: string }) => void;
  toggleTheme: (next: "light" | "dark") => void;
  toggleFocusMode: () => void;
  openNewNote: () => void;
  goBack: () => void;
  goForward: () => void;
  reindex: () => Promise<void>;
  toast: (text: string, tone?: "info" | "error" | "success") => void;
};

export function useGlobalShortcuts(options: UseGlobalShortcutsOptions) {
  const {
    prefs,
    lang,
    view,
    note,
    searchQuery,
    paletteOpen,
    setPaletteOpen,
    setSearchAutoFocus,
    setRightOpen,
    setSidebarOpen,
    focusMode,
    resolvedTheme,
    openSearch,
    navigate,
    toggleTheme,
    toggleFocusMode,
    openNewNote,
    goBack,
    goForward,
    reindex,
    toast,
  } = options;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Inside the editor Mod-K is the link editor: ProseMirror
      // preventDefaults it, and matchesShortcut then keeps the palette
      // closed. While the palette itself is open the toggle must still
      // close it even though cmdk consumed Ctrl-K for selection
      // movement, hence ignoreDefaultPrevented only in that state.
      if (
        matchesShortcut(event, prefs.shortcuts.commandPalette, {
          ignoreDefaultPrevented: paletteOpen,
        })
      ) {
        event.preventDefault();
        if (paletteOpen) setPaletteOpen(false);
        else openSearch("");
        return;
      }
      if (paletteOpen) return;
      // Already handled closer to the target (editor keymap, dialogs,
      // fullscreen table Escape, …): global keys must not also fire.
      if (event.defaultPrevented) return;
      if (event.key === "Escape" && focusMode) {
        event.preventDefault();
        toggleFocusMode();
        return;
      }
      // Full-text search, theme, copy-link and rebuild are safe while
      // editing (none of them is a text operation).
      if (matchesShortcut(event, prefs.shortcuts.search)) {
        event.preventDefault();
        setSearchAutoFocus(true);
        navigate("search", { query: searchQuery });
        return;
      }
      if (matchesShortcut(event, prefs.shortcuts.toggleTheme)) {
        event.preventDefault();
        toggleTheme(resolvedTheme === "dark" ? "light" : "dark");
        return;
      }
      if (matchesShortcut(event, prefs.shortcuts.copyLink)) {
        if (note) {
          event.preventDefault();
          void navigator.clipboard
            .writeText(`[[${note.title}]]`)
            .then(() => toast(tr(lang, "双链已复制", "Link copied"), "success"))
            .catch(() => toast(tr(lang, "复制失败", "Copy failed"), "error"));
        }
        return;
      }
      if (matchesShortcut(event, prefs.shortcuts.rebuildIndex)) {
        event.preventDefault();
        void reindex();
        return;
      }
      if (matchesShortcut(event, prefs.shortcuts.focusMode)) {
        event.preventDefault();
        toggleFocusMode();
        return;
      }
      const target = event.target as HTMLElement | null;
      const editing =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (editing) return;
      if (matchesShortcut(event, prefs.shortcuts.settings)) {
        event.preventDefault();
        navigate("settings");
      } else if (matchesShortcut(event, prefs.shortcuts.newNote)) {
        event.preventDefault();
        openNewNote();
      } else if (matchesShortcut(event, prefs.shortcuts.goHome)) {
        event.preventDefault();
        navigate("home");
      } else if (matchesShortcut(event, prefs.shortcuts.navBack)) {
        event.preventDefault();
        goBack();
      } else if (matchesShortcut(event, prefs.shortcuts.navForward)) {
        event.preventDefault();
        goForward();
      } else if (view === "editor" && matchesShortcut(event, prefs.shortcuts.toggleRightPanel)) {
        event.preventDefault();
        setRightOpen((v) => !v);
      } else if (matchesShortcut(event, prefs.shortcuts.toggleSidebar)) {
        event.preventDefault();
        setSidebarOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
}
