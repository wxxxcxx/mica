import { createContext, useContext, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { Lang } from "@/lib/i18n";
import type { Prefs } from "@/lib/prefs";
import type {
  AttachmentInfo,
  AuditReport,
  AuthMe,
  IndexStatus,
  NoteDetail,
  NoteSummary,
  TagMetadata,
  TemplateInfo,
} from "@/lib/types";
import type { ViewName } from "@/components/Sidebar";
import type { SaveState } from "@/components/Topbar";
import type { SearchScope } from "@/pages/SearchPage";
import type { VaultCollection } from "@/lib/vaultStore";

// Shared application state and callbacks owned by the root layout and
// consumed by the file-route page components. Routing state itself
// (current view, note path, files directory, search query) lives in the
// TanStack Router location; the fields below that mirror it are the
// layout's remembered values for when a page is not active.
export type AppContextValue = {
  lang: Lang;
  view: ViewName;
  saveState: SaveState;
  offline: boolean;
  activeTag: string | null;
  prefs: Prefs;
  setPrefs: (next: Prefs) => void;
  auth: AuthMe | null;
  // Per-collection readiness: false until that collection first
  // settles (success or failure). Data surfaces gate their skeleton
  // on the collections they render, not on the whole vault.
  collectionReady: Record<VaultCollection, boolean>;
  // Last failure per collection (data retained); null when healthy.
  collectionError: Record<VaultCollection, Error | null>;
  // True while the note named by the editor route is being fetched.
  noteLoading: boolean;
  notes: NoteSummary[];
  folders: string[];
  folderIcons: Record<string, string>;
  tags: TagMetadata[];
  attachments: AttachmentInfo[];
  templates: TemplateInfo[];
  indexStatus: IndexStatus | null;
  audit: AuditReport | null;
  inboxCount: number;
  trashCount: number;
  healthCount: number;
  reindexing: boolean;
  // The loaded note detail, plus the selected note path: the editor route
  // parameter while editing, otherwise the most recently opened note.
  note: NoteDetail | null;
  setNote: Dispatch<SetStateAction<NoteDetail | null>>;
  selected: string | null;
  // The files directory from the route while on the files page, otherwise
  // the most recently drilled directory.
  filesDir: string | null;
  // The search query from the route while on the search page, otherwise
  // the most recent query.
  searchQuery: string;
  searchScope: SearchScope;
  setSearchScope: Dispatch<SetStateAction<SearchScope>>;
  searchAutoFocus: boolean;
  setSearchAutoFocus: Dispatch<SetStateAction<boolean>>;
  searchScrollRef: MutableRefObject<number>;
  navigate: (view: ViewName, options?: { replace?: boolean; query?: string }) => void;
  openNote: (path: string) => void;
  openSearch: (seed?: string) => void;
  openTagSearch: (tag: string) => void;
  drillDir: (dir: string | null, options?: { replace?: boolean }) => void;
  goBack: () => void;
  openNewNote: () => void;
  // Reload collections (default all), merging with in-flight fetches.
  refreshData: (scope?: readonly VaultCollection[]) => Promise<void>;
  // Known-stale after a mutation: force a fresh fetch of the scope
  // (default all), superseding any in-flight fetch.
  invalidateData: (scope?: readonly VaultCollection[]) => Promise<void>;
  reindex: () => Promise<void>;
  toast: (text: string, tone?: "info" | "error" | "success") => void;
  toggleTheme: (next: "light" | "dark") => void;
  resolvedTheme: "light" | "dark";
  logout: () => Promise<void>;
  registerEditorFlush: (flush: (() => Promise<boolean>) | null) => void;
  flushEditor: () => Promise<boolean>;
  // Source-mode toggle session command: EditorView registers its
  // handler while mounted; palette/search invoke toggleSource.
  registerToggleSource: (toggle: (() => void) | null) => void;
  toggleSource: () => void;
  setHistoryPath: Dispatch<SetStateAction<string | null>>;
  setSaveState: Dispatch<SetStateAction<SaveState>>;
  handleWiki: (target: string, embed: boolean) => Promise<void>;
  reloadSelectedNote: () => void;
};

export const AppContext = createContext<AppContextValue | null>(null);

export function useAppContext(): AppContextValue {
  const value = useContext(AppContext);
  if (!value) {
    throw new Error("useAppContext must be used within the application layout");
  }
  return value;
}
