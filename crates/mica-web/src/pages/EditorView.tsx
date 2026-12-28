import { useVaultContext, useNavigationContext, useEditorContext } from "@/app/context";
import { usePreferences, useTranslation } from "@/app/preferences";
import { useToast } from "@/lib/toast";
import { useIsMobile, useMediaQuery } from "@/lib/useMediaQuery";
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  AtSign,
  BookOpen,
  ChevronRight,
  Clock,
  FileCode2,
  History,
  ImagePlus,
  Pencil,
  SlidersHorizontal,
  Tag,
  TriangleAlert,
  X,
} from "lucide-react";
import { apiClient, ApiError, assetUrl } from "@/lib/api";
import type { AttachmentInfo, NoteDetail, NoteSummary } from "@/lib/types";
import { tr } from "@/lib/i18n";
import { matchesShortcut } from "@/lib/prefs";
import { formatDate, formatDateTime, formatDisplay } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  aliasChipClass,
  aliasCopyClass,
  coverActionBtnClass,
  coverActionsClass,
  coverAddClass,
  coverAddWrapClass,
  coverClass,
  coverEditActionsClass,
  coverEditClass,
  coverEditInputClass,
  coverEditItemClass,
  coverEditListClass,
  coverImgClass,
  editorEmptyClass,
  editorHeadClass,
  editorPageClass,
  editorScrollClass,
  editorViewClass,
  pageActionActiveClass,
  pageActionsClass,
  pageIconClass,
  pageIconHasCoverClass,
  pageIconInputClass,
  propAddClass,
  propEmptyClass,
  propInputClass,
  propLabelClass,
  propRowClass,
  propTimeClass,
  propValuesClass,
  propsClass,
  propsSepClass,
  propsToggleClass,
  sourceEditorClass,
  tagChipRemoveClass,
  titleInputClass,
} from "@/lib/homeEditorClasses";
import { positionKeyboardBarNow, useKeyboardBar } from "@/lib/keyboardBar";
import { AnchoredPortal, BodyPortal, Modal } from "@/components/ui";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Toggle } from "@/components/ui/toggle";
import { canToggleReading, resolvePageMode } from "@/lib/readingMode";
import { EmojiPicker } from "@/components/EmojiPicker";
import { COVER_PRESETS, coverPresetOf, randomCoverPreset } from "@/lib/presets";
const TiptapEditor = lazy(() =>
  import("@/components/tiptap/TiptapEditor").then((mod) => ({ default: mod.TiptapEditor })),
);
import { noteBodyAndGuard } from "@/components/tiptap/guard";
import { createEditorViewHost } from "./editorViewHost";
import { sourceCompletionAt } from "@/components/tiptap/completion";
import {
  applicableSourceRedo,
  applicableSourceUndo,
  applySourceRedo,
  applySourceUndo,
  pushSourceUndo,
  type SourceUndoStacks,
} from "@/lib/sourceUndo";
import { splitFrontmatter } from "@/lib/markdown";
import { errorMessage } from "@/lib/errorMessage";
import {
  buildSavePayload,
  isDirty,
  KEEPALIVE_LIMIT_BYTES,
  payloadBytes,
  planUnloadSave,
  SaveQueue,
  type SaveBaseline,
  type SaveFields,
} from "@/lib/saveQueue";
import type { SaveState } from "@/components/Topbar";
import { BlurFade } from "@/components/ui/blur-fade";
import { Skeleton } from "@/components/ui/skeleton";
import { DelayedSkeleton } from "@/components/LoadingSkeleton";
import { useReducedMotion } from "motion/react";

type WikiCompletion = {
  start: number;
  end: number;
  query: string;
  embed: boolean;
  tagMode: boolean;
  x: number;
  y: number;
};

type SavedSnapshot = SaveBaseline;

function snapshotFromNote(note: NoteDetail): SavedSnapshot {
  const split = splitFrontmatter(note.content, note.frontmatter_format);
  return {
    prefix: split.prefix,
    title: note.title,
    icon: note.icon ?? "",
    cover: note.cover ?? "",
    tags: [...note.tags],
    aliases: [...(note.aliases ?? [])],
    body: split.body,
    hash: note.content_hash ?? "",
  };
}

/**
 * Body enter transition (design `.bf` block fade): the properties
 * head is already on screen from the progressive preview, so only
 * the body BlurFades in when the detail lands and the editor mounts.
 * Keyed by note path at the call site — saving, typing, and
 * reading/source toggles never replay it. Once settled, the filter
 * is removed for real (same `main-transition-settled` treatment as
 * the layout transition) so the wrapper never stays a containing
 * block for the editor's fixed toolbars and menus.
 */
function NoteBodyFade({ children }: { children: ReactNode }) {
  const reducedMotion = useReducedMotion();
  const [settled, setSettled] = useState(false);
  return (
    <BlurFade
      className={settled ? "main-transition-settled [filter:none]!" : undefined}
      duration={reducedMotion ? 0 : 0.4}
      offset={reducedMotion ? 0 : 6}
      blur={reducedMotion ? "0px" : "6px"}
      variant={
        settled
          ? ({
              hidden: { y: 0, opacity: 1, filter: "none" },
              visible: { y: 0, opacity: 1, filter: "none" },
            } as { hidden: { y: number }; visible: { y: number } })
          : undefined
      }
      onAnimationComplete={() => {
        if (!settled) setSettled(true);
      }}
    >
      {children}
    </BlurFade>
  );
}

export function EditorView({ note }: { note: NoteDetail }) {
  const vault = useVaultContext();
  const navigation = useNavigationContext();
  const editor = useEditorContext();
  const { attachments, templates } = vault;
  const { lang, prefs } = usePreferences();
  const allNotes = vault.notes;
  const onSaved = (updated: NoteDetail) => {
    editor.setNote(updated);
    void vault.invalidateData();
  };
  const onWiki = (target: string, embed: boolean) => void editor.handleWiki(target, embed);
  const onOpenTag = navigation.openTagSearch;
  const onToast = useToast();
  const onOpenHistory = () => editor.setHistoryPath(note.path);
  const onSaveStateChange = editor.setSaveState;
  const onRegisterFlush = editor.registerEditorFlush;
  const initial = noteBodyAndGuard(note.content, note.frontmatter_format);
  const initialBody = initial.body;
  const [title, setTitle] = useState(note.title);
  const [icon, setIcon] = useState(note.icon ?? "");
  const [cover, setCover] = useState(note.cover ?? "");
  const [tags, setTags] = useState<string[]>(note.tags);
  const [aliases, setAliases] = useState<string[]>(note.aliases ?? []);
  const [tagInput, setTagInput] = useState("");
  const [coverEditOpen, setCoverEditOpen] = useState(false);
  const [iconEditOpen, setIconEditOpen] = useState(false);
  const [coverDraft, setCoverDraft] = useState("");
  const [aliasInput, setAliasInput] = useState("");
  const [body, setBody] = useState(initialBody);
  const [baseline, setBaseline] = useState<SavedSnapshot>(() => snapshotFromNote(note));
  const [sourceMode, setSourceMode] = useState(false);
  // Page-level reading mode (AFFiNE header toggle): per-note session
  // state, reset on note switch below, never persisted — opening a
  // note always lands editable. Mutually exclusive with source mode.
  const [readingMode, setReadingMode] = useState(false);
  // Whole-file text (frontmatter included) while source mode is on.
  const [sourceText, setSourceText] = useState<string | null>(() =>
    initial.hits.length > 0 ? note.content : null,
  );
  const sourceTextRef = useRef(sourceText);
  sourceTextRef.current = sourceText;
  // Slot for the editor shell's link-dialog opener (host.commands).
  const linkEditorRef = useRef<(() => void) | null>(null);
  // ADR 0019 guard: bodies with constructs Tiptap would corrupt open in
  // source mode until the user explicitly opts into block editing.
  const [guardOverride, setGuardOverride] = useState(false);
  // Guard decision is frozen at note load: rescanning the baseline
  // after every autosave would flip the editor into/out of source mode
  // mid-edit when the user types (or removes) a guarded construct.
  const [guardSnapshot, setGuardSnapshot] = useState(() => ({
    path: note.path,
    hits: initial.hits,
  }));
  const symbolBarRef = useRef<HTMLDivElement | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [conflict, setConflict] = useState(false);
  const [conflictBusy, setConflictBusy] = useState(false);
  const [errorNonce, setErrorNonce] = useState(0);
  const [completion, setCompletion] = useState<WikiCompletion | null>(null);
  const sourceRef = useRef<HTMLTextAreaElement>(null);
  const titleInputRef = useRef<HTMLTextAreaElement>(null);
  const bodyRef = useRef(body);
  const baselineRef = useRef(baseline);
  baselineRef.current = baseline;
  const titleRef = useRef(title);
  const iconRef = useRef(icon);
  const coverRef = useRef(cover);
  const tagsRef = useRef(tags);
  const aliasesRef = useRef(aliases);
  const notePathRef = useRef(note.path);
  const conflictRef = useRef(conflict);
  const loadedPathRef = useRef<string | null>(null);
  const ownSavedHashRef = useRef<string | null>(null);
  const retryDelayRef = useRef(1000);
  const inFlightPayloadRef = useRef<string | null>(null);
  const keepalivePayloadRef = useRef<string | null>(null);
  // Serialized save queue (see lib/saveQueue): one PATCH in flight,
  // later requests coalesce into a follow-up built against the fresh
  // baseline hash. Indirection refs keep the queue's callbacks on the
  // latest render's closures.
  const saveOnceRef = useRef<(overwrite: boolean) => Promise<boolean>>(async () => true);
  const queueRef = useRef<SaveQueue | null>(null);
  if (queueRef.current === null) {
    queueRef.current = new SaveQueue(
      (overwrite) => saveOnceRef.current(overwrite),
      () => computeDirtyRef.current(),
    );
  }
  const flushRef = useRef<() => Promise<boolean>>(async () => true);
  const computeDirtyRef = useRef<() => boolean>(() => false);
  const sendKeepaliveRef = useRef<() => void>(() => undefined);
  const unloadPlanRef = useRef<() => ReturnType<typeof planUnloadSave>>(() => ({
    action: "none",
  }));
  const reconcileKeepaliveRef = useRef<() => void>(() => undefined);
  // Source-mode-only undo stack for discrete inserts (symbol bar,
  // completion). Tiptap owns undo/redo in block mode via StarterKit
  // history; this stack must never intercept it (see the key handler).
  const sourceUndoRef = useRef<SourceUndoStacks>({ undo: [], redo: [] });
  const isPhone = useIsMobile();
  const isNarrow = useMediaQuery("(max-width: 1024px)");
  const [propsOpen, setPropsOpen] = useState(() => !isPhone);
  // Source-mode symbol bar: glued to the visual viewport's bottom
  // edge like the mobile editor toolbar (lib/keyboardBar); with
  // the keyboard closed on a phone it rests above the tab bar.
  const { keyboardOpen: symbolBarKeyboardOpen } = useKeyboardBar(symbolBarRef, {
    closedOffset: isPhone ? 58 : 0,
  });

  bodyRef.current = body;
  titleRef.current = title;
  iconRef.current = icon;
  coverRef.current = cover;
  tagsRef.current = tags;
  aliasesRef.current = aliases;
  notePathRef.current = note.path;
  conflictRef.current = conflict;
  const dirty = isDirty({ title, icon, cover, tags, aliases, body, sourceText }, baseline);

  const guardHits = guardSnapshot.hits;
  const guarded = guardHits.length > 0 && !guardOverride;
  const effectiveSource = sourceMode || guarded;
  const pageMode = resolvePageMode({ reading: readingMode, source: effectiveSource });
  const effectiveSourceRef = useRef(effectiveSource);
  effectiveSourceRef.current = effectiveSource;

  function setBaselineSnapshot(next: SavedSnapshot) {
    baselineRef.current = next;
    setBaseline(next);
  }

  function clearSourceUndo() {
    sourceUndoRef.current = { undo: [], redo: [] };
  }

  // Entering source mode flushes first so the whole-file text starts
  // from the saved frontmatter; leaving flushes the source edits and
  // re-derives title/tags/body from the saved file. If the flush fails
  // (conflict), stay put — the dialog owns the next step. Leaving also
  // drops the source undo stack so a later source session can never
  // jump back over Tiptap edits.
  async function enterSourceMode() {
    if (!(await flushRef.current())) return;
    setReadingMode(false);
    setCoverEditOpen(false);
    setIconEditOpen(false);
    clearSourceUndo();
    setCompletion(null);
    setSourceText((baselineRef.current.prefix ?? "") + bodyRef.current);
    setSourceMode(true);
  }

  async function exitSourceMode() {
    if (!(await flushRef.current())) return;
    clearSourceUndo();
    setCompletion(null);
    const snapshot = baselineRef.current;
    setTitle(snapshot.title);
    setIcon(snapshot.icon);
    setCover(snapshot.cover);
    setTags(snapshot.tags);
    setAliases(snapshot.aliases);
    bodyRef.current = snapshot.body;
    setBody(snapshot.body);
    setSourceText(null);
    setGuardOverride(true);
    setSourceMode(false);
  }

  function toggleSourceMode() {
    if (effectiveSourceRef.current) void exitSourceMode();
    else void enterSourceMode();
  }

  useEffect(() => {
    if (
      note.path === loadedPathRef.current &&
      (note.content_hash ?? "") === ownSavedHashRef.current
    ) {
      return;
    }
    const snapshot = snapshotFromNote(note);
    loadedPathRef.current = note.path;
    ownSavedHashRef.current = null;
    setBaselineSnapshot(snapshot);
    titleRef.current = snapshot.title;
    iconRef.current = snapshot.icon;
    coverRef.current = snapshot.cover;
    tagsRef.current = snapshot.tags;
    aliasesRef.current = snapshot.aliases;
    bodyRef.current = snapshot.body;
    setTitle(snapshot.title);
    setIcon(snapshot.icon);
    setCover(snapshot.cover);
    setTags(snapshot.tags);
    setAliases(snapshot.aliases);
    setBody(snapshot.body);
    setCompletion(null);
    clearSourceUndo();
    setConflict(false);
    setConflictBusy(false);
    keepalivePayloadRef.current = null;
    setGuardOverride(false);
    const hits = noteBodyAndGuard(note.content, note.frontmatter_format).hits;
    setGuardSnapshot({ path: note.path, hits });
    setSourceMode(false);
    setReadingMode(false);
    setSourceText(hits.length > 0 ? note.content : null);
    setSaveState("saved");
    retryDelayRef.current = 1000;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [note.path, note.content_hash]);

  useEffect(() => {
    if (isPhone) setPropsOpen(false);
  }, [isPhone]);

  useEffect(() => {
    const el = titleInputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [title]);

  useEffect(() => {
    const isEditorField = (el: Element | null) => {
      if (!el || !el.closest(".editor-view")) return false;
      if (el.closest(".modal-overlay, .cmd-overlay")) return false;
      if (el.closest(".page-icon-input, .props, .page-actions, .cover-edit, .editor-toolbar, .mica-mobile-toolbar")) return false;
      return el.matches(".title-input, .source-editor") || Boolean(el.closest(".tiptap-doc"));
    };
    let timer: number | null = null;
    const sync = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        document.body.classList.toggle("editing", isEditorField(document.activeElement));
      }, 0);
    };
    document.addEventListener("focusin", sync);
    document.addEventListener("focusout", sync);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      document.removeEventListener("focusin", sync);
      document.removeEventListener("focusout", sync);
      document.body.classList.remove("editing");
    };
  }, []);

  useEffect(() => {
    if (queueRef.current?.isRunning) return;
    if (!dirty) setSaveState("saved");
    else setSaveState((current) => (current === "error" ? "error" : "dirty"));
  }, [dirty]);

  useEffect(() => {
    onSaveStateChange(saveState);
  }, [saveState, onSaveStateChange]);

  /**
   * Discrete source-mode inserts (symbol bar, completion) record an
   * undo entry: the textarea's native stack cannot see programmatic
   * value changes, so without this Ctrl+Z after a symbol insert did
   * nothing (or undid older typing).
   */
  function applyDiscreteBody(next: string, caretAfter: number, caretBefore: number) {
    const previous = sourceTextRef.current ?? bodyRef.current;
    if (previous === next) return;
    pushSourceUndo(sourceUndoRef.current, {
      before: previous,
      after: next,
      caretBefore,
      caretAfter,
    });
    sourceTextRef.current = next;
    setSourceText(next);
  }

  function restoreSourceCaret(caret: number) {
    requestAnimationFrame(() => {
      const textarea = sourceRef.current;
      if (!textarea) return;
      textarea.focus();
      const clamped = Math.max(0, Math.min(caret, textarea.value.length));
      textarea.setSelectionRange(clamped, clamped);
    });
  }

  function undoEdit() {
    const applied = applySourceUndo(sourceUndoRef.current, sourceTextRef.current ?? bodyRef.current);
    if (!applied) {
      onToast(tr(lang, "没有可撤销的操作", "Nothing to undo"), "info");
      return;
    }
    sourceTextRef.current = applied.value;
    setSourceText(applied.value);
    setCompletion(null);
    restoreSourceCaret(applied.caret);
  }

  function redoEdit() {
    const applied = applySourceRedo(sourceUndoRef.current, sourceTextRef.current ?? bodyRef.current);
    if (!applied) {
      onToast(tr(lang, "没有可重做的操作", "Nothing to redo"), "info");
      return;
    }
    sourceTextRef.current = applied.value;
    setSourceText(applied.value);
    setCompletion(null);
    restoreSourceCaret(applied.caret);
  }

  // Source-mode toggle as a registered session command (command
  // palette / search page invoke editor.toggleSource; the editor's own
  // toolbar goes through host.commands.toggleSource). Re-registered
  // every render so the handler closure is never stale.
  const onRegisterToggleSource = editor.registerToggleSource;
  useEffect(() => {
    onRegisterToggleSource(toggleSourceMode);
    return () => onRegisterToggleSource(null);
  });

  function currentFields(): SaveFields {
    return {
      sourceText: sourceTextRef.current,
      title: titleRef.current,
      icon: iconRef.current,
      cover: coverRef.current,
      tags: tagsRef.current,
      aliases: aliasesRef.current,
      body: bodyRef.current,
    };
  }

  function computeDirty() {
    return isDirty(currentFields(), baselineRef.current);
  }

  function currentPayloadJson(): string | null {
    const payload = buildSavePayload(currentFields(), baselineRef.current, false);
    return payload ? JSON.stringify(payload) : null;
  }

  function unloadPlan() {
    return planUnloadSave({
      dirty: computeDirty(),
      conflict: conflictRef.current,
      payloadJson: currentPayloadJson(),
      inFlightJson: inFlightPayloadRef.current,
    });
  }

  function sendKeepaliveSave() {
    const plan = unloadPlan();
    // "blocked" reasons were already surfaced by the beforeunload
    // prompt; if the user leaves anyway, still send whatever fits the
    // keepalive quota — it can only win the CAS race or 409, never
    // corrupt, and not sending would guarantee the edits are lost.
    // Conflict is the exception: never send over an external edit.
    if (plan.action === "none") return;
    if (plan.action === "blocked" && plan.reason === "conflict") return;
    const json = plan.action === "send" ? plan.json : currentPayloadJson();
    if (!json || payloadBytes(json) > KEEPALIVE_LIMIT_BYTES) return;
    const path = notePathRef.current;
    keepalivePayloadRef.current = json;
    void apiClient.patchNoteKeepalive(path, json).catch(() => undefined);
  }

  async function saveOnce(overwrite: boolean): Promise<boolean> {
    const payload = buildSavePayload(currentFields(), baselineRef.current, overwrite);
    if (!payload) {
      setSaveState(computeDirty() ? "dirty" : "saved");
      return true;
    }
    // Capture the path with the payload: if the user switches notes
    // while this save is in flight, the response belongs to the old
    // note and must not overwrite the new note's baseline/state.
    const path = notePathRef.current;
    const payloadJson = JSON.stringify(payload);
    setSaveState("saving");
    inFlightPayloadRef.current = payloadJson;
    try {
      const updated = await apiClient.patchNote(path, payload, {
        keepalive: payloadBytes(payloadJson) <= KEEPALIVE_LIMIT_BYTES,
      });
      if (notePathRef.current !== path) return true;
      ownSavedHashRef.current = updated.content_hash ?? "";
      setBaselineSnapshot(snapshotFromNote(updated));
      onSaved(updated);
      conflictRef.current = false;
      setConflict(false);
      retryDelayRef.current = 1000;
      if (sourceTextRef.current != null) {
        // Frontmatter may have changed title/tags/icon/cover; reflect
        // the saved file in the head (the textarea keeps the user's
        // current text, which may already be ahead of this save).
        const snapshot = snapshotFromNote(updated);
        setTitle(snapshot.title);
        setIcon(snapshot.icon);
        setCover(snapshot.cover);
        setTags(snapshot.tags);
        setAliases(snapshot.aliases);
        bodyRef.current = snapshot.body;
        setBody(snapshot.body);
      }
      setSaveState(computeDirty() ? "dirty" : "saved");
      // No toast per autosave: the top-bar save state is the signal.
      return true;
    } catch (err) {
      if (notePathRef.current !== path) return true;
      // A newer keepalive payload already superseded this save on
      // pagehide; its CAS win makes this 409 expected, not a conflict.
      // The baseline is stale either way, so reconcile against the
      // server instead of trusting local state (bfcache restore).
      if (
        err instanceof ApiError &&
        err.status === 409 &&
        keepalivePayloadRef.current !== null &&
        keepalivePayloadRef.current !== payloadJson
      ) {
        reconcileKeepaliveRef.current();
        return true;
      }
      if (err instanceof ApiError && err.status === 409) {
        // Pause autosave until the user picks a resolution in the
        // (non-dismissible) conflict dialog; retrying here would just
        // 409 and re-open it in a loop.
        conflictRef.current = true;
        setConflict(true);
        setSaveState("error");
      } else {
        setSaveState("error");
        retryDelayRef.current = Math.min(retryDelayRef.current * 2, 30000);
        setErrorNonce((value) => value + 1);
        onToast(errorMessage(err, tr(lang, "保存失败", "Save failed")), "error");
      }
      return false;
    } finally {
      if (inFlightPayloadRef.current === payloadJson) inFlightPayloadRef.current = null;
    }
  }
  saveOnceRef.current = saveOnce;

  function save(overwrite = false): Promise<boolean> {
    // While a conflict is unresolved, only the dialog's explicit
    // overwrite may save; autosave / Ctrl+S / retry must not spin
    // against the CAS and re-open the dialog.
    if (conflictRef.current && !overwrite) return Promise.resolve(false);
    return queueRef.current!.request(overwrite);
  }

  async function flush(): Promise<boolean> {
    const ok = await queueRef.current!.whenIdle();
    if (!ok) return false;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      if (!computeDirty()) return true;
      if (conflictRef.current) return false;
      if (!(await save())) return false;
    }
    return !computeDirty();
  }

  /**
   * After a pagehide keepalive, the page may come back (bfcache) with
   * a stale baseline: the keepalive may have landed (server now holds
   * exactly our edits), may have lost the CAS race, or may never have
   * arrived. Reconcile instead of letting the next autosave 409 into
   * a spurious conflict — or worse, overwrite.
   */
  function reconcileAfterKeepalive() {
    if (keepalivePayloadRef.current === null) return;
    const path = notePathRef.current;
    void apiClient
      .note(path)
      .then((detail) => {
        if (notePathRef.current !== path) return;
        keepalivePayloadRef.current = null;
        const server = snapshotFromNote(detail);
        if (server.hash === baselineRef.current.hash) {
          // Keepalive never landed; save normally through the queue.
          if (computeDirty() && !conflictRef.current) void save();
          return;
        }
        const fields = currentFields();
        const serverMatchesLocal =
          fields.sourceText != null
            ? (server.prefix ?? "") + server.body === fields.sourceText
            : server.body === fields.body &&
          (server.title === fields.title.trim() || fields.title.trim() === "") &&
          server.icon === fields.icon.trim() &&
          server.cover === fields.cover.trim() &&
          JSON.stringify(server.tags) === JSON.stringify(fields.tags) &&
          JSON.stringify(server.aliases) === JSON.stringify(fields.aliases);
        if (serverMatchesLocal) {
          // Our keepalive landed; adopt its hash as the new baseline.
          ownSavedHashRef.current = server.hash;
          setBaselineSnapshot(server);
          onSaved(detail);
          setSaveState(computeDirty() ? "dirty" : "saved");
        } else {
          // Someone else's edit won; surface the conflict dialog.
          conflictRef.current = true;
          setConflict(true);
          setSaveState("error");
        }
      })
      .catch(() => undefined);
  }
  reconcileKeepaliveRef.current = reconcileAfterKeepalive;

  /** Conflict resolution: discard local edits, load the server version. */
  async function resolveConflictLoadLatest() {
    if (conflictBusy) return;
    setConflictBusy(true);
    const path = notePathRef.current;
    try {
      const detail = await apiClient.note(path);
      if (notePathRef.current !== path) return;
      if ((detail.content_hash ?? "") === baselineRef.current.hash) {
        // Server is back at our baseline (external edit reverted);
        // nothing to load, just resume saving.
        conflictRef.current = false;
        setConflict(false);
        setSaveState(computeDirty() ? "dirty" : "saved");
        if (computeDirty()) void save();
        return;
      }
      // Hand the fresh detail up; the note-load effect resets the
      // editor (and clears undo history via the external-sync path)
      // and clears the conflict. Until it lands the dialog stays up.
      onSaved(detail);
      onToast(tr(lang, "已载入最新内容", "Loaded latest version"), "success");
    } catch (err) {
      onToast(errorMessage(err, tr(lang, "载入失败", "Reload failed")), "error");
    } finally {
      setConflictBusy(false);
    }
  }

  /** Conflict resolution: keep local edits as a new note, then load latest. */
  async function resolveConflictSaveCopy() {
    if (conflictBusy) return;
    setConflictBusy(true);
    const fields = currentFields();
    const path = notePathRef.current;
    const slash = path.lastIndexOf("/");
    const dir = slash >= 0 ? path.slice(0, slash + 1) : "";
    const stem = (slash >= 0 ? path.slice(slash + 1) : path).replace(/\.md$/i, "");
    try {
      // Explicit unique path in the same folder: creating by title
      // alone would slugify to the existing note's path and fail with
      // NoteAlreadyExists.
      let created: NoteSummary | null = null;
      let lastError: unknown = null;
      for (let attempt = 1; attempt <= 20 && !created; attempt += 1) {
        const suffix = attempt === 1 ? " (conflict copy)" : ` (conflict copy ${attempt})`;
        try {
          created = await apiClient.createNote({
            title: fields.title.trim() || baselineRef.current.title || tr(lang, "无标题", "Untitled"),
            path: `${dir}${stem}${suffix}.md`,
            body:
              fields.sourceText != null
                ? splitFrontmatter(fields.sourceText).body
                : fields.body,
            tags: fields.tags,
            aliases: fields.aliases,
            ...(fields.icon.trim() ? { icon: fields.icon.trim() } : {}),
            ...(fields.cover.trim() ? { cover: fields.cover.trim() } : {}),
          });
        } catch (err) {
          lastError = err;
          if (!(err instanceof ApiError) || err.status !== 409) break;
        }
      }
      if (!created) throw lastError ?? new Error("Save copy failed");
      onToast(
        tr(lang, `已另存为 ${created.path}`, `Saved a copy as ${created.path}`),
        "success",
      );
    } catch (err) {
      onToast(errorMessage(err, tr(lang, "另存失败", "Save copy failed")), "error");
      setConflictBusy(false);
      return;
    }
    setConflictBusy(false);
    await resolveConflictLoadLatest();
  }

  flushRef.current = flush;
  computeDirtyRef.current = computeDirty;
  sendKeepaliveRef.current = sendKeepaliveSave;
  unloadPlanRef.current = unloadPlan;
  useEffect(() => {
    onRegisterFlush?.(() => flushRef.current());
    return () => onRegisterFlush?.(null);
  }, [onRegisterFlush]);

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      // Prompt whenever closing could lose edits: unsaved changes in
      // general, and specifically when the unload plan is blocked
      // (payload over the keepalive quota, a same-hash in-flight race,
      // or an unresolved conflict). Staying lets the serialized queue
      // land everything; leaving still fires the keepalive copy.
      // The one silent case is an identical keepalive payload already
      // in flight — those exact edits are already on their way.
      if (!computeDirtyRef.current()) return;
      if (unloadPlanRef.current().action === "none") return;
      event.preventDefault();
      event.returnValue = "";
    };
    const onPageHide = () => {
      sendKeepaliveRef.current();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      // Restored from bfcache after a keepalive send: reconcile the
      // baseline against whatever actually landed.
      if (event.persisted) reconcileKeepaliveRef.current();
    };
    const onVisibilityChange = () => {
      // Tab hidden (mobile switch/kill often skips beforeunload):
      // start a normal serialized save now while the page is alive,
      // which also covers payloads too large for keepalive.
      if (document.visibilityState === "hidden") void flushRef.current();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  useEffect(() => {
    return () => {
      void flushRef.current();
    };
  }, []);
  useEffect(() => {
    // Autosave pauses while a conflict is unresolved; the dialog's
    // explicit choices are the only way forward.
    if (!dirty || conflict) return;
    const delay = saveState === "error" ? retryDelayRef.current : 1600;
    const timer = window.setTimeout(() => {
      void save();
    }, delay);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty, title, tags, aliases, cover, icon, body, sourceText, baseline, saveState, conflict, errorNonce]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Already handled closer to the target (e.g. the editor keymap's
      // Mod-E inline code): save/source/undo must not also fire for
      // the same keypress.
      if (event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (matchesShortcut(event, prefs.shortcuts.save)) {
        event.preventDefault();
        void save();
        return;
      }
      if (matchesShortcut(event, prefs.shortcuts.markdownSource)) {
        event.preventDefault();
        toggleSourceMode();
        return;
      }
      const key = event.key.toLowerCase();
      const isUndo = (event.metaKey || event.ctrlKey) && !event.altKey && key === "z" && !event.shiftKey;
      const isRedo =
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        ((key === "z" && event.shiftKey) || key === "y");
      if (!isUndo && !isRedo) return;
      // The legacy undo stack only serves full-source mode. In block
      // mode Tiptap's own history handles undo/redo, so never
      // intercept keys from inside .tiptap-doc (or anywhere else
      // outside effectiveSource).
      if (!effectiveSource) return;
      if (target?.closest?.(".tiptap-doc, .modal-overlay, .cmd-overlay")) return;
      const inSourceEditor = Boolean(target?.closest?.(".source-editor"));
      if ((target?.tagName === "TEXTAREA" || target?.tagName === "INPUT") && !inSourceEditor) {
        return;
      }
      // Inside the source textarea, only intercept when a discrete
      // insert is exactly undoable; otherwise the native stack owns
      // Ctrl+Z for ordinary typing.
      const applicable = isUndo
        ? applicableSourceUndo(sourceUndoRef.current, sourceTextRef.current ?? bodyRef.current)
        : applicableSourceRedo(sourceUndoRef.current, sourceTextRef.current ?? bodyRef.current);
      if (inSourceEditor && !applicable) return;
      if (!applicable) return;
      event.preventDefault();
      if (isUndo) undoEdit();
      else redoEdit();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  function detectCompletion(event: React.KeyboardEvent | React.MouseEvent) {
    if (!prefs.wikiComplete) {
      setCompletion(null);
      return;
    }
    const textarea = sourceRef.current;
    if (!textarea) return;
    const rect = textarea.getBoundingClientRect();
    const x = "clientX" in event ? event.clientX : rect.left + 24;
    const y = "clientY" in event ? event.clientY : rect.top + 24;
    // Shared trigger logic: Chinese-glued triggers fire, code/math
    // contexts and heading `#` do not (see tiptap/completion).
    const match = sourceCompletionAt(textarea.value, textarea.selectionStart);
    if (!match) {
      setCompletion(null);
      return;
    }
    setCompletion({ ...match, x, y: y + 18 });
  }

  function insertCompletion(value: string) {
    if (!completion) return;
    const textarea = sourceRef.current;
    if (!textarea) return;
    const current = textarea.value;
    const next = `${current.slice(0, completion.start)}${value}${current.slice(completion.end)}`;
    const cursor = completion.start + value.length;
    applyDiscreteBody(next, cursor, completion.end);
    setCompletion(null);
    requestAnimationFrame(() => {
      textarea.focus();
      textarea.setSelectionRange(cursor, cursor);
    });
  }

  const allTags = useMemo(
    () => Array.from(new Set(allNotes.flatMap((item) => item.tags))).sort((a, b) => a.localeCompare(b)),
    [allNotes],
  );

  const completionCandidates = useMemo(() => {
    if (!completion) {
      return { notes: [] as NoteSummary[], attachments: [] as AttachmentInfo[], tags: [] as string[] };
    }
    const q = completion.query.toLowerCase();
    if (completion.tagMode) {
      return {
        notes: [] as NoteSummary[],
        attachments: [] as AttachmentInfo[],
        tags: allTags.filter((tag) => tag.toLowerCase().includes(q)).slice(0, 8),
      };
    }
    if (completion.embed) {
      return {
        notes: [] as NoteSummary[],
        attachments: attachments
          .filter((item) => item.path.toLowerCase().includes(q) || item.path.split("/").pop()?.toLowerCase().includes(q))
          .slice(0, 8),
        tags: [] as string[],
      };
    }
    const notes = allNotes
      .filter((item) => {
        if (item.path === note.path) return false;
        return (
          item.title.toLowerCase().includes(q) ||
          item.path.toLowerCase().includes(q) ||
          (item.aliases ?? []).some((alias) => alias.toLowerCase().includes(q))
        );
      })
      .slice(0, 8);
    return { notes, attachments: [] as AttachmentInfo[], tags: [] as string[] };
  }, [completion, allNotes, attachments, note.path, allTags]);

  const coverPreset = coverPresetOf(cover);
  const coverSrc = cover.startsWith("http://") || cover.startsWith("https://")
    ? cover
    : assetUrl(cover);

  function insertFullSourceText(text: string) {
    const textarea = sourceRef.current;
    if (!textarea) return;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const next = `${textarea.value.slice(0, start)}${text}${textarea.value.slice(end)}`;
    const caret = start + text.length;
    applyDiscreteBody(next, caret, start);
    requestAnimationFrame(() => {
      textarea.focus();
      textarea.setSelectionRange(caret, caret);
    });
  }

  function insertSourceSymbol(text: string) {
    if (effectiveSource) insertFullSourceText(text);
  }

  function handleSourceSymbolTab() {
    if (effectiveSource) insertFullSourceText("  ");
  }

  function handleSourceSymbolDone() {
    if (effectiveSource) void exitSourceMode();
  }

  const wikiTargets = useMemo(() => {
    const set = new Set<string>();
    for (const item of allNotes) {
      set.add(item.title.toLowerCase());
      set.add(item.path.replace(/\.md$/i, "").toLowerCase());
      set.add((item.path.split("/").pop() ?? "").replace(/\.md$/i, "").toLowerCase());
      for (const alias of item.aliases ?? []) set.add(alias.toLowerCase());
    }
    return set;
  }, [allNotes]);
  const isWikiResolved = useCallback(
    (target: string) => wikiTargets.has(target.trim().toLowerCase()),
    [wikiTargets],
  );
  // The EditorHost adapter: everything the block editor may ask of
  // this page / the vault, in one grouped object (see
  // components/tiptap/host.ts). Rebuilt per render; the editor reads
  // it through a live ref.
  const editorHost = createEditorViewHost({
    readOnly: readingMode,
    notePath: note.path,
    value: body,
    onChange: (next) => {
      // Synchronous ref update: a flush during unmount or note switch
      // must see this body before React rerenders.
      bodyRef.current = next;
      setBody(next);
    },
    notes: allNotes,
    attachments,
    templates,
    isWikiResolved,
    openWiki: onWiki,
    openTag: onOpenTag,
    toggleSource: toggleSourceMode,
    linkEditorRef,
  });
  const hasCover = prefs.showCover && cover.trim() !== "";
  const coverEditor = coverEditOpen && (
    <AnchoredPortal
      className={coverEditClass}
      role="dialog"
      ariaLabel={tr(lang, "封面", "Cover")}
      align={hasCover ? "end" : "start"}
      alignOffset={hasCover ? -16 : 0}
      onAnchorLost={() => setCoverEditOpen(false)}
      onClose={() => setCoverEditOpen(false)}
    >
      <div className="cover-presets" role="group" aria-label={tr(lang, "预制封面", "Preset covers")}>
        {COVER_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className={cn("cover-preset", cover === `preset:${preset.id}` && "active")}
            style={{ background: preset.background }}
            title={tr(lang, preset.zh, preset.en)}
            aria-label={tr(lang, preset.zh, preset.en)}
            onClick={() => {
              setCover(`preset:${preset.id}`);
              setCoverEditOpen(false);
            }}
          />
        ))}
        <button
          type="button"
          className="cover-preset cover-preset-random"
          title={tr(lang, "随机封面", "Random cover")}
          aria-label={tr(lang, "随机封面", "Random cover")}
          onClick={() => {
            setCover(`preset:${randomCoverPreset().id}`);
            setCoverEditOpen(false);
          }}
        >
          🎲
        </button>
      </div>
      <input
        className={coverEditInputClass}
        value={coverDraft}
        autoFocus
        onChange={(e) => setCoverDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            setCover(coverDraft.trim());
            setCoverEditOpen(false);
          }
          if (e.key === "Escape") setCoverEditOpen(false);
        }}
        placeholder={tr(lang, "附件路径或图片链接", "Attachment path or image URL")}
        aria-label={tr(lang, "封面路径", "Cover path")}
      />
      {attachments.some((item) => item.kind === "image") && (
        <div className={coverEditListClass}>
          {attachments
            .filter((item) => item.kind === "image")
            .slice(0, 8)
            .map((item) => (
              <button
                key={item.path}
                type="button"
                className={cn(coverEditItemClass, "mono")}
                onClick={() => {
                  setCover(item.path);
                  setCoverEditOpen(false);
                }}
              >
                {item.path}
              </button>
            ))}
        </div>
      )}
      <div className={coverEditActionsClass}>
        <Button variant="default"
          type="button"
          className="btn btn-primary btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto bg-primary text-primary-foreground shadow-[var(--shadow-sm)] hover:opacity-[0.88] h-[27px] px-2 text-xs"
          onClick={() => {
            setCover(coverDraft.trim());
            setCoverEditOpen(false);
          }}
        >
          {tr(lang, "确定", "Apply")}
        </Button>
        <Button variant="ghost" type="button" className="btn btn-ghost btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)] h-[27px] px-2 text-xs" onClick={() => setCoverEditOpen(false)}>
          {tr(lang, "取消", "Cancel")}
        </Button>
      </div>
    </AnchoredPortal>
  );

  return (
    <div className={editorViewClass}>
      <div className={cn(pageActionsClass, (dirty || sourceMode || readingMode || saveState === "error") && "pinned opacity-100")}>
        <Toggle
          size="sm"
          className="h-[27px] gap-1 px-2 text-xs"
          pressed={readingMode}
          disabled={!canToggleReading(pageMode)}
          onPressedChange={(pressed) => {
            setReadingMode(pressed);
            if (pressed) {
              setCoverEditOpen(false);
              setIconEditOpen(false);
            }
          }}
          aria-label={tr(lang, "阅读模式", "Reading mode")}
          title={
            canToggleReading(pageMode)
              ? readingMode
                ? tr(lang, "切回编辑", "Back to editing")
                : tr(lang, "阅读模式：正文不可编辑，防误触", "Reading mode: body is not editable")
              : tr(lang, "源码模式下不可切换阅读，先切回块编辑", "Unavailable in source mode; switch back to blocks first")
          }
        >
          {readingMode ? <Pencil className="size-3.5" /> : <BookOpen className="size-3.5" />}
          {readingMode ? tr(lang, "编辑", "Edit") : tr(lang, "阅读", "Reading")}
        </Toggle>
        <Button variant="ghost"
          type="button"
          className={cn("btn btn-ghost btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)] h-[27px] px-2 text-xs", propsOpen && pageActionActiveClass)}
          onClick={() => setPropsOpen((v) => !v)}
          aria-expanded={propsOpen}
        >
          <SlidersHorizontal className="size-3.5" />
          {tr(lang, "属性", "Properties")}
        </Button>
        <Button variant="ghost" type="button" className="btn btn-ghost btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)] h-[27px] px-2 text-xs" onClick={onOpenHistory}>
          <History className="size-3.5" />
          {tr(lang, "历史", "History")}
        </Button>
        <Button variant="ghost"
          type="button"
          className={cn("btn btn-ghost btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)] h-[27px] px-2 text-xs", effectiveSource && pageActionActiveClass)}
          aria-pressed={effectiveSource}
          onClick={toggleSourceMode}
        >
          <FileCode2 className="size-3.5" />
          {effectiveSource ? tr(lang, "块编辑", "Blocks") : tr(lang, "源码模式", "Source")}
        </Button>
        {saveState === "error" && !conflict && (
          <Button variant="outline" type="button" className="btn btn-outline btn-xs save-retry h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent h-[27px] px-2 text-xs" onClick={() => void save()}>
            {tr(lang, "重试保存", "Retry save")}
          </Button>
        )}
      </div>

      <div className={editorScrollClass} data-scroll-restoration-id="editor-scroll">
        {hasCover && (
          <div className={coverClass}>
            {coverPreset ? (
              <div className="cover-preset-bg" style={{ background: coverPreset.background }} aria-hidden="true" />
            ) : (
              <img className={coverImgClass} src={coverSrc} alt="" onError={(e) => ((e.target as HTMLImageElement).style.display = "none")} />
            )}
            {!readingMode && (
            <div className={coverActionsClass}>
              <Button variant="ghost"
                type="button"
                className={cn("btn btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto h-[27px] px-2 text-xs", coverActionBtnClass)}
                onClick={() => {
                  setCoverDraft(cover);
                  setCoverEditOpen((v) => !v);
                }}
              >
                {tr(lang, "更换封面", "Change cover")}
              </Button>
              <Button variant="ghost" type="button" className={cn("btn btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto h-[27px] px-2 text-xs", coverActionBtnClass)} onClick={() => setCover("")}>
                {tr(lang, "移除", "Remove")}
              </Button>
            </div>
            )}
            {coverEditor}
          </div>
        )}
        <article
          className={cn(editorPageClass, hasCover && "has-cover")}
          data-page-width={prefs.pageWidth}
          style={{ maxWidth: prefs.pageWidth === "narrow" ? 680 : prefs.pageWidth === "wide" ? 920 : 780 }}
        >
          {!hasCover && prefs.showCover && !readingMode && (
            <div className={coverAddWrapClass}>
              <Button variant="ghost"
                type="button"
                className={cn("btn btn-ghost btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)] h-[27px] px-2 text-xs", coverAddClass)}
                onClick={() => {
                  setCoverDraft(cover);
                  setCoverEditOpen((v) => !v);
                }}
              >
                <ImagePlus className="size-3.5" />
                {tr(lang, "添加封面", "Add cover")}
              </Button>
              {coverEditor}
            </div>
          )}

          <div className={editorHeadClass}>
            <div className={cn(pageIconClass, hasCover && pageIconHasCoverClass)}>
              <button
                type="button"
                className={cn(pageIconInputClass, "page-icon-button")}
                aria-label={tr(lang, "页面图标", "Page icon")}
                aria-expanded={iconEditOpen}
                disabled={readingMode}
                title={readingMode ? undefined : tr(lang, "更换图标", "Change icon")}
                onClick={() => setIconEditOpen((v) => !v)}
              >
                {icon || "🪨"}
              </button>
              {iconEditOpen && (
                <AnchoredPortal
                  className="icon-edit"
                  role="dialog"
                  ariaLabel={tr(lang, "选择图标", "Choose icon")}
                  align="start"
                  onAnchorLost={() => setIconEditOpen(false)}
                  onClose={() => setIconEditOpen(false)}
                >
                  <EmojiPicker
                    value={icon}
                    onPick={(emoji) => {
                      setIcon(emoji);
                      setIconEditOpen(false);
                    }}
                    onRemove={() => {
                      setIcon("");
                      setIconEditOpen(false);
                    }}
                  />
                </AnchoredPortal>
              )}
            </div>
            <textarea
              ref={titleInputRef}
              className={titleInputClass}
              value={title}
              rows={1}
              onChange={(e) => setTitle(e.target.value.replace(/\n/g, ""))}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  const target = effectiveSource
                    ? sourceRef.current
                    : document.querySelector<HTMLElement>(".tiptap-doc");
                  target?.focus();
                }
              }}
              placeholder={tr(lang, "无标题", "Untitled")}
              aria-label={tr(lang, "标题", "Title")}
              readOnly={effectiveSource || readingMode}
              title={effectiveSource ? tr(lang, "源码模式下在 frontmatter 里改标题", "Edit the title in the frontmatter while in source mode") : undefined}
            />
          </div>
          <button
            type="button"
            className={propsToggleClass}
            aria-expanded={propsOpen}
            aria-controls="page-props"
            onClick={() => setPropsOpen((v) => !v)}
          >
            <SlidersHorizontal className="size-3.5" />
            <span>{tr(lang, "属性 · 别名 / 标签", "Properties · aliases / tags")}</span>
            <ChevronRight className="size-3.5 props-toggle-chev" />
          </button>
          {propsOpen && (
            <fieldset className={propsClass} id="page-props" disabled={effectiveSource || readingMode}>
              <div className={propRowClass}>
                <span className={propLabelClass}>
                  <AtSign className="size-3.5" />
                  {tr(lang, "别名", "Aliases")}
                </span>
                <div className={propValuesClass}>
                  {aliases.length === 0 && (
                    <span className={propEmptyClass}>{tr(lang, "暂无别名", "No aliases")}</span>
                  )}
                  {aliases.map((alias) => (
                    <span key={alias} className={cn("tag-chip alias-chip inline-flex items-center gap-1 rounded-full border border-transparent bg-secondary px-[7px] py-0.5 text-[11.5px] whitespace-nowrap text-secondary-foreground", aliasChipClass)}>
                      <button
                        type="button"
                        className={aliasCopyClass}
                        title={tr(lang, `点击复制双链 [[${alias}]]`, `Copy [[${alias}]]`)}
                        onClick={() => {
                          void navigator.clipboard?.writeText(`[[${alias}]]`).then(
                            () => onToast(tr(lang, "别名双链已复制", "Alias link copied"), "success"),
                            () => onToast(tr(lang, "无法访问剪贴板", "Clipboard unavailable"), "error"),
                          );
                        }}
                      >
                        {alias}
                      </button>
                      <button type="button" className={tagChipRemoveClass} onClick={() => setAliases((list) => list.filter((item) => item !== alias))} aria-label={tr(lang, "移除别名", "Remove alias")}>
                        <X className="size-3" />
                      </button>
                    </span>
                  ))}
                  <input
                    className={cn(propInputClass, propAddClass)}
                    value={aliasInput}
                    onChange={(e) => setAliasInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && aliasInput.trim()) {
                        e.preventDefault();
                        const value = aliasInput.trim();
                        if (!aliases.includes(value)) setAliases((list) => [...list, value]);
                        setAliasInput("");
                      }
                    }}
                    placeholder={tr(lang, "+ 添加别名", "+ Add alias")}
                    aria-label={tr(lang, "添加别名", "Add alias")}
                  />
                </div>
              </div>
              <div className={propRowClass}>
                <span className={propLabelClass}>
                  <Tag className="size-3.5" />
                  {tr(lang, "标签", "Tags")}
                </span>
                <div className={propValuesClass}>
                  {tags.map((tag) => (
                    <span key={tag} className="tag-chip inline-flex items-center gap-1 rounded-full border border-transparent bg-secondary px-[7px] py-0.5 text-[11.5px] whitespace-nowrap text-secondary-foreground">
                      <button type="button" className={aliasCopyClass} onClick={() => onOpenTag(tag)}>
                        #{tag}
                      </button>
                      <button type="button" className={tagChipRemoveClass} onClick={() => setTags((list) => list.filter((item) => item !== tag))} aria-label={tr(lang, "移除标签", "Remove tag")}>
                        <X className="size-3" />
                      </button>
                    </span>
                  ))}
                  <input
                    className={cn(propInputClass, propAddClass)}
                    value={tagInput}
                    onChange={(e) => setTagInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && tagInput.trim()) {
                        e.preventDefault();
                        const value = tagInput.trim().replace(/^#/, "");
                        if (value && !tags.includes(value)) setTags((list) => [...list, value]);
                        setTagInput("");
                      }
                    }}
                    placeholder={tr(lang, "+ 添加", "+ Add")}
                    aria-label={tr(lang, "添加标签", "Add tag")}
                  />
                </div>
              </div>
              <div className={propRowClass}>
                <span className={propLabelClass}>
                  <Clock className="size-3.5" />
                  {tr(lang, "更新时间", "Updated")}
                </span>
                <div className={propValuesClass}>
                  <span
                    className={propTimeClass}
                    title={`created ${note.created ?? ""} · updated ${note.updated ?? ""}`}
                  >
                    {formatDisplay(note.updated, prefs)}（{formatDateTime(note.updated, prefs)}）
                    {" · "}
                    {tr(lang, "创建于", "Created")} {formatDate(note.created, prefs)}
                  </span>
                </div>
              </div>
            </fieldset>
          )}
          <div className={propsSepClass} aria-hidden="true" />
          {guarded && (
            <Alert className="guard-banner my-3.5 mb-1">
              <TriangleAlert aria-hidden="true" />
              <AlertDescription className="min-w-0 flex-1">
                {tr(
                  lang,
                  `此笔记含块编辑会损坏的构造（${guardHits.map((hit) => hit.zh).join("、")}），已在源码模式打开。`,
                  `This note contains constructs block editing would corrupt (${guardHits.map((hit) => hit.en).join(", ")}); opened in source mode.`,
                )}
              </AlertDescription>
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="shrink-0 transition-transform motion-safe:active:scale-95"
                onClick={() => void exitSourceMode()}
              >
                {tr(lang, "仍用块编辑", "Use block editor anyway")}
              </Button>
            </Alert>
          )}
          <NoteBodyFade key={note.path}>
          {effectiveSource ? (
            <textarea
              ref={sourceRef}
              className={sourceEditorClass}
              value={sourceText ?? body}
              onChange={(e) => {
                sourceUndoRef.current.redo = [];
                sourceTextRef.current = e.target.value;
                setSourceText(e.target.value);              }}
              onMouseUp={(e) => detectCompletion(e)}
              onKeyUp={(e) => detectCompletion(e)}
              spellCheck={prefs.spellcheck}
              aria-label={tr(lang, "Markdown 源码", "Markdown source")}
            />
          ) : (
            <Suspense
              fallback={
                <div className="tiptap-wrap" style={{ minHeight: 240 }} aria-busy="true">
                  <DelayedSkeleton>
                    <div aria-hidden="true" className="flex flex-col gap-[14px] pt-[6px]">
                      {["92%", "78%", "86%", "64%"].map((w) => (
                        <Skeleton key={w} style={{ width: w, height: 13 }} />
                      ))}
                    </div>
                  </DelayedSkeleton>
                </div>
              }
            >
            <TiptapEditor host={editorHost} />
            </Suspense>
          )}
          </NoteBodyFade>

        </article>
      </div>

      {isNarrow && effectiveSource && (
        <BodyPortal>
        <div
          ref={(element) => {
            symbolBarRef.current = element;
            positionKeyboardBarNow(element, symbolBarKeyboardOpen ? 0 : isPhone ? 58 : 0);
          }}
          className="source-symbolbar"
          role="toolbar"
          aria-label={tr(lang, "Markdown 符号", "Markdown symbols")}
          style={symbolBarKeyboardOpen ? { paddingBottom: 6 } : undefined}
        >
          {["|", "-", "```", "$", ">", "#", "[[", "]]", "(", ")", "\\", "/", "*"].map((symbol) => (
            <button
              key={symbol}
              type="button"
              className="symbol-btn mono"
              aria-label={tr(lang, `插入 ${symbol}`, `Insert ${symbol}`)}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => insertSourceSymbol(symbol)}
            >
              {symbol}
            </button>
          ))}
          <button
            type="button"
            className="symbol-btn wide"
            onPointerDown={(event) => event.preventDefault()}
            onClick={handleSourceSymbolTab}
          >
            {tr(lang, "跳格", "Next cell")}
          </button>
          <button
            type="button"
            className="symbol-btn wide done"
            onPointerDown={(event) => event.preventDefault()}
            onClick={handleSourceSymbolDone}
          >
            {tr(lang, "完成", "Done")}
          </button>
        </div>
        </BodyPortal>
      )}

      {completion && (
        <BodyPortal>
        <div
          className="fixed z-[98] max-h-60 w-[min(280px,calc(100vw-16px))] overflow-y-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
          style={{ left: `clamp(8px, ${completion.x}px, calc(100vw - 288px))`, top: `clamp(8px, ${completion.y}px, calc(100dvh - 248px))` }}
          onMouseDown={(event) => event.preventDefault()}
        >
          {completion.tagMode && (
            <>
              {completionCandidates.tags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground"
                  onClick={() => insertCompletion(`#${tag} `)}
                >
                  <span className="truncate">#{tag}</span>
                </button>
              ))}
              {completion.query &&
                !completionCandidates.tags.some(
                  (tag) => tag.toLowerCase() === completion.query.toLowerCase(),
                ) && (
                  <button
                    type="button"
                    className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground"
                    onClick={() => insertCompletion(`#${completion.query} `)}
                  >
                    {tr(lang, `创建标签 #${completion.query}`, `Create tag #${completion.query}`)}
                  </button>
                )}
              {completionCandidates.tags.length === 0 && !completion.query && (
                <div className="muted-text p-2 text-[12.5px] text-muted-foreground">{tr(lang, "还没有标签", "No tags yet")}</div>
              )}
            </>
          )}
          {!completion.tagMode && completionCandidates.notes.map((candidate) => (
            <button
              key={candidate.path}
              type="button"
              className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground"
              onClick={() => insertCompletion(`[[${candidate.title || candidate.path.replace(/\.md$/i, "")}]]`)}
            >
              <span className="truncate">{candidate.title || candidate.path}</span>
              <span className="ml-auto mono text-xs opacity-60">{candidate.path}</span>
            </button>
          ))}
          {!completion.tagMode &&
            completionCandidates.attachments.map((item) => (
              <button
                key={item.path}
                type="button"
                className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground"
                onClick={() => insertCompletion(`![[${item.path}]]`)}
              >
                <span className="truncate">{item.path.split("/").pop()}</span>
                <span className="ml-auto mono text-xs opacity-60">{item.path}</span>
              </button>
            ))}
          {!completion.tagMode &&
            completionCandidates.notes.length === 0 &&
            completionCandidates.attachments.length === 0 && (
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground"
                onClick={() => insertCompletion(`${completion.embed ? "![[" : "[["}${completion.query}]]`)}
              >
                {tr(lang, `创建链接：${completion.query || "新笔记"}`, `Link: ${completion.query || "new note"}`)}
              </button>
            )}
        </div>
        </BodyPortal>
      )}

      <Modal
        open={conflict}
        dismissible={false}
        title={tr(lang, "笔记已在别处修改", "This note changed elsewhere")}
        onClose={() => undefined}
        footer={
          <>
            <Button variant="outline"
              type="button"
              className="btn btn-outline h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent"
              disabled={conflictBusy}
              onClick={() => void resolveConflictSaveCopy()}
            >
              {tr(lang, "另存为副本", "Save mine as a copy")}
            </Button>
            <Button variant="outline"
              type="button"
              className="btn btn-outline h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent"
              disabled={conflictBusy}
              onClick={() => void resolveConflictLoadLatest()}
            >
              {tr(lang, "载入最新内容", "Load latest")}
            </Button>
            <Button variant="outline"
              type="button"
              className="btn btn-danger h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:rgba(224,62,62,0.4)] bg-card text-destructive shadow-none hover:bg-[rgba(224,62,62,0.08)] hover:text-destructive"
              disabled={conflictBusy}
              onClick={() => {
                conflictRef.current = false;
                setConflict(false);
                void save(true);
              }}
            >
              {tr(lang, "用当前内容覆盖", "Overwrite with mine")}
            </Button>
          </>
        }
      >
        <p className="text-sm text-[var(--muted-foreground)]">
          {tr(
            lang,
            "这篇笔记在你编辑期间被其他程序或窗口修改了，自动保存已暂停。请选择：载入最新内容（放弃当前编辑）、用当前内容覆盖，或先把当前编辑另存为副本再载入最新内容。",
            "The note was changed by another program or window while you were editing, so autosave is paused. Load the latest version (discarding your edits), overwrite it with your edits, or save your edits as a copy first and then load the latest.",
          )}
        </p>
      </Modal>
    </div>
  );
}

export function EditorEmpty() {
  const { lang } = useTranslation();
  return (
    <div className={editorEmptyClass}>
      <h2>{tr(lang, "选择一篇笔记开始编辑", "Choose a note to start editing")}</h2>
      <p>{tr(lang, "或者从搜索面板新建一篇。", "Or create a new note from the search palette.")}</p>
    </div>
  );
}

