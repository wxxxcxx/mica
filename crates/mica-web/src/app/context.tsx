// Application state, split by domain. There is deliberately no
// single AppContext: it had grown to 49 fields across five
// unrelated concerns, and because the provider value was rebuilt
// on every layout render, any change (a save-state flip, the
// 4-second index poll) re-rendered every consumer — sidebar,
// topbar, and whichever page was open — whether or not it read
// the changed field.
//
// Each context below is one concern, provided with a memoized
// value in layout.tsx, so a change re-renders only that domain's
// consumers. Components subscribe to exactly the domains they
// read; most pages need one or two.
//
// Ambient preferences (language, theme, prefs) and toasts are NOT
// here: see app/preferences.tsx and lib/toast.ts — components
// consume those directly, never via props or context plumbing.
import { createContext, useContext, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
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

// Vault collections and their derived counts. The collections
// themselves live in the external vault store (lib/vaultStore);
// this is its React projection plus the mutation entry points.
export type VaultContextValue = {
  offline: boolean;
  // Per-collection readiness: false until that collection first
  // settles (success or failure). Data surfaces gate their skeleton
  // on the collections they render, not on the whole vault.
  collectionReady: Record<VaultCollection, boolean>;
  // Last failure per collection (data retained); null when healthy.
  collectionError: Record<VaultCollection, Error | null>;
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
  // Reload collections (default all), merging with in-flight fetches.
  refreshData: (scope?: readonly VaultCollection[]) => Promise<void>;
  // Known-stale after a mutation: force a fresh fetch of the scope
  // (default all), superseding any in-flight fetch.
  invalidateData: (scope?: readonly VaultCollection[]) => Promise<void>;
  reindex: () => Promise<void>;
};

// Where the user is and how to move. Routing state itself lives in
// the TanStack Router location; selected/filesDir mirror it with
// the layout's remembered values for when a page is not active.
export type NavigationContextValue = {
  view: ViewName;
  // The editor route parameter while editing, otherwise the most
  // recently opened note.
  selected: string | null;
  // The files directory from the route while on the files page,
  // otherwise the most recently drilled directory.
  filesDir: string | null;
  navigate: (view: ViewName, options?: { replace?: boolean; query?: string }) => void;
  openNote: (path: string) => void;
  openSearch: (seed?: string) => void;
  openTagSearch: (tag: string) => void;
  drillDir: (dir: string | null, options?: { replace?: boolean }) => void;
  goBack: () => void;
  openNewNote: () => void;
};

// Who is signed in.
export type SessionContextValue = {
  auth: AuthMe | null;
  logout: () => Promise<void>;
};

// The open note and the editor session commands other surfaces
// invoke (palette, right panel, history). EditorView registers
// flush/toggle-source handlers while mounted.
export type EditorContextValue = {
  saveState: SaveState;
  setSaveState: Dispatch<SetStateAction<SaveState>>;
  // True while the note named by the editor route is being fetched.
  noteLoading: boolean;
  note: NoteDetail | null;
  setNote: Dispatch<SetStateAction<NoteDetail | null>>;
  registerEditorFlush: (flush: (() => Promise<boolean>) | null) => void;
  flushEditor: () => Promise<boolean>;
  registerToggleSource: (toggle: (() => void) | null) => void;
  toggleSource: () => void;
  handleWiki: (target: string, embed: boolean) => Promise<void>;
  reloadSelectedNote: () => void;
  setHistoryPath: Dispatch<SetStateAction<string | null>>;
};

// Search page state that must survive leaving and returning.
export type SearchContextValue = {
  // The query from the route while on the search page, otherwise
  // the most recent query.
  searchQuery: string;
  // Tag named by a "#tag" query (palette or search), for highlighting.
  activeTag: string | null;
  searchScope: SearchScope;
  setSearchScope: Dispatch<SetStateAction<SearchScope>>;
  searchAutoFocus: boolean;
  setSearchAutoFocus: Dispatch<SetStateAction<boolean>>;
  searchScrollRef: MutableRefObject<number>;
};

function makeContext<T>(name: string) {
  const context = createContext<T | null>(null);
  function useValue(): T {
    const value = useContext(context);
    if (!value) {
      throw new Error(`${name} must be used within the application layout`);
    }
    return value;
  }
  return { Provider: context.Provider, useValue };
}

const vault = makeContext<VaultContextValue>("useVaultContext");
const navigation = makeContext<NavigationContextValue>("useNavigationContext");
const session = makeContext<SessionContextValue>("useSessionContext");
const editor = makeContext<EditorContextValue>("useEditorContext");
const search = makeContext<SearchContextValue>("useSearchContext");

export const VaultProvider = vault.Provider;
export const NavigationProvider = navigation.Provider;
export const SessionProvider = session.Provider;
export const EditorProvider = editor.Provider;
export const SearchProvider = search.Provider;

export const useVaultContext = vault.useValue;
export const useNavigationContext = navigation.useValue;
export const useSessionContext = session.useValue;
export const useEditorContext = editor.useValue;
export const useSearchContext = search.useValue;
