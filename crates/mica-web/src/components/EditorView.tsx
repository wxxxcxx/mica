import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AtSign,
  ChevronRight,
  Clock,
  Copy,
  FileCode2,
  FileText,
  History,
  ImagePlus,
  PanelRight,
  SlidersHorizontal,
  Tag,
  TriangleAlert,
  X,
} from "lucide-react";
import { apiClient, ApiError, encodePath } from "@/lib/api";
import type { AttachmentInfo, NoteDetail, NoteSummary } from "@/lib/types";
import type { Lang } from "@/lib/i18n";
import { tr } from "@/lib/i18n";
import type { Prefs } from "@/lib/prefs";
import { matchesShortcut } from "@/lib/prefs";
import { formatDate, formatDateTime, formatDisplay } from "@/lib/format";
import { cn } from "@/lib/utils";
import { AnchoredPortal, BodyPortal, Modal } from "./ui";
import { Alert, AlertDescription } from "./ui/alert";
import { Button } from "./ui/button";
import { EmojiPicker } from "./EmojiPicker";
import { COVER_PRESETS, coverPresetOf, randomCoverPreset } from "@/lib/presets";
const TiptapEditor = lazy(() =>
  import("./tiptap/TiptapEditor").then((mod) => ({ default: mod.TiptapEditor })),
);
import { noteBodyAndGuard } from "./tiptap/guard";
import { stripFrontmatter } from "@/lib/markdown";
import type { SaveState } from "./Topbar";

type WikiCompletion = {
  start: number;
  end: number;
  query: string;
  embed: boolean;
  tagMode: boolean;
  x: number;
  y: number;
};

type SavedSnapshot = {
  title: string;
  icon: string;
  cover: string;
  tags: string[];
  aliases: string[];
  body: string;
  hash: string;
};

function snapshotFromNote(note: NoteDetail): SavedSnapshot {
  return {
    title: note.title,
    icon: note.icon ?? "",
    cover: note.cover ?? "",
    tags: [...note.tags],
    aliases: [...(note.aliases ?? [])],
    body: stripFrontmatter(note.content, note.frontmatter_format),
    hash: note.content_hash ?? "",
  };
}

export function EditorView({
  lang,
  prefs,
  note,
  allNotes,
  attachments,
  onSaved,
  onOpenNote,
  onWiki,
  onOpenTag,
  onToast,
  onReload,
  onOpenHistory,
  onSaveStateChange,
  onRegisterFlush,
  rightOpen,
  onToggleRight,
}: {
  lang: Lang;
  prefs: Prefs;
  note: NoteDetail;
  allNotes: NoteSummary[];
  attachments: AttachmentInfo[];
  onSaved: (updated: NoteDetail) => void;
  onOpenNote: (path: string) => void;
  onWiki: (target: string, embed: boolean) => void;
  onOpenTag: (tag: string) => void;
  onToast: (text: string, tone?: "info" | "error" | "success") => void;
  onReload: () => void;
  onOpenHistory: () => void;
  onSaveStateChange: (state: SaveState) => void;
  onRegisterFlush?: (flush: (() => Promise<boolean>) | null) => void;
  rightOpen?: boolean;
  onToggleRight?: () => void;
}) {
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
  const [symbolBarBottom, setSymbolBarBottom] = useState(0);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [conflict, setConflict] = useState(false);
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
  const savingRef = useRef(false);
  const savePromiseRef = useRef<Promise<boolean> | null>(null);
  const pendingSaveRef = useRef(false);
  const pendingOverwriteRef = useRef(false);
  const retryDelayRef = useRef(1000);
  const inFlightHashRef = useRef<string | null>(null);
  const inFlightPayloadRef = useRef<string | null>(null);
  const keepalivePayloadRef = useRef<string | null>(null);
  const flushRef = useRef<() => Promise<boolean>>(async () => true);
  const computeDirtyRef = useRef<() => boolean>(() => false);
  const sendKeepaliveRef = useRef<() => void>(() => undefined);
  // Source-mode-only undo stack for discrete inserts (symbol bar,
  // completion). Tiptap owns undo/redo in block mode via StarterKit
  // history; this stack must never intercept it (see the key handler).
  const undoStackRef = useRef<string[]>([]);
  const redoStackRef = useRef<string[]>([]);
  const [propsOpen, setPropsOpen] = useState(() =>
    typeof window === "undefined" ? true : !window.matchMedia("(max-width: 767px)").matches,
  );
  const [isNarrow, setIsNarrow] = useState(() =>
    typeof window === "undefined" ? false : window.matchMedia("(max-width: 1024px)").matches,
  );
  const [isPhone, setIsPhone] = useState(() =>
    typeof window === "undefined" ? false : window.matchMedia("(max-width: 767px)").matches,
  );

  bodyRef.current = body;
  titleRef.current = title;
  iconRef.current = icon;
  coverRef.current = cover;
  tagsRef.current = tags;
  aliasesRef.current = aliases;
  notePathRef.current = note.path;
  conflictRef.current = conflict;
  const dirty =
    (title.trim() || baseline.title) !== baseline.title ||
    icon.trim() !== baseline.icon ||
    cover.trim() !== baseline.cover ||
    JSON.stringify(tags) !== JSON.stringify(baseline.tags) ||
    JSON.stringify(aliases) !== JSON.stringify(baseline.aliases) ||
    body !== baseline.body;

  const guardHits = guardSnapshot.hits;
  const guarded = guardHits.length > 0 && !guardOverride;
  const effectiveSource = sourceMode || guarded;

  function setBaselineSnapshot(next: SavedSnapshot) {
    baselineRef.current = next;
    setBaseline(next);
  }

  function clearSourceUndo() {
    undoStackRef.current = [];
    redoStackRef.current = [];
  }

  // Leaving source mode drops the source undo stack so a later source
  // session can never jump back over Tiptap edits.
  function toggleSourceMode() {
    clearSourceUndo();
    setCompletion(null);
    setSourceMode((value) => !value);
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
    setGuardOverride(false);
    setGuardSnapshot({
      path: note.path,
      hits: noteBodyAndGuard(note.content, note.frontmatter_format).hits,
    });
    setSaveState("saved");
    retryDelayRef.current = 1000;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [note.path, note.content_hash]);

  useEffect(() => {
    const narrow = window.matchMedia("(max-width: 1024px)");
    const phone = window.matchMedia("(max-width: 767px)");
    const update = () => {
      setIsNarrow(narrow.matches);
      setIsPhone(phone.matches);
    };
    update();
    narrow.addEventListener("change", update);
    phone.addEventListener("change", update);
    return () => {
      narrow.removeEventListener("change", update);
      phone.removeEventListener("change", update);
    };
  }, []);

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
    if (!isNarrow || !effectiveSource) return;
    const update = () => {
      const viewport = window.visualViewport;
      const inset = viewport
        ? Math.max(0, window.innerHeight - (viewport.offsetTop + viewport.height))
        : 0;
      setSymbolBarBottom(isPhone ? (inset > 40 ? inset : 58) : inset);
    };
    update();
    window.addEventListener("resize", update);
    window.visualViewport?.addEventListener("resize", update);
    window.visualViewport?.addEventListener("scroll", update);
    return () => {
      window.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("scroll", update);
    };
  }, [isNarrow, isPhone, effectiveSource]);

  useEffect(() => {
    if (savingRef.current) return;
    if (!dirty) setSaveState("saved");
    else setSaveState((current) => (current === "error" ? "error" : "dirty"));
  }, [dirty]);

  useEffect(() => {
    onSaveStateChange(saveState);
  }, [saveState, onSaveStateChange]);

  function pushUndo(previous: string) {
    if (previous === bodyRef.current) return;
    const stack = undoStackRef.current;
    if (stack[stack.length - 1] === previous) return;
    stack.push(previous);
    if (stack.length > 100) stack.shift();
    redoStackRef.current = [];
  }

  function applyDiscreteBody(next: string) {
    const previous = bodyRef.current;
    if (previous === next) return;
    pushUndo(previous);
    bodyRef.current = next;
    setBody(next);
  }

  function undoEdit() {
    const previous = undoStackRef.current.pop();
    if (!previous) {
      onToast(tr(lang, "没有可撤销的操作", "Nothing to undo"), "info");
      return;
    }
    redoStackRef.current.push(bodyRef.current);
    bodyRef.current = previous;
    setBody(previous);
    setCompletion(null);
  }

  function redoEdit() {
    const next = redoStackRef.current.pop();
    if (!next) {
      onToast(tr(lang, "没有可重做的操作", "Nothing to redo"), "info");
      return;
    }
    undoStackRef.current.push(bodyRef.current);
    bodyRef.current = next;
    setBody(next);
    setCompletion(null);
  }

  useEffect(() => {
    const onToggleSource = () => toggleSourceMode();
    window.addEventListener("mica:toggle-source", onToggleSource);
    return () => window.removeEventListener("mica:toggle-source", onToggleSource);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function currentEffectiveBody() {
    return bodyRef.current;
  }

  function computeDirty() {
    const base = baselineRef.current;
    const titleNow = titleRef.current.trim();
    return (
      (titleNow || base.title) !== base.title ||
      iconRef.current.trim() !== base.icon ||
      coverRef.current.trim() !== base.cover ||
      JSON.stringify(tagsRef.current) !== JSON.stringify(base.tags) ||
      JSON.stringify(aliasesRef.current) !== JSON.stringify(base.aliases) ||
      currentEffectiveBody() !== base.body
    );
  }

  function buildSavePayload(overwrite: boolean) {
    const base = baselineRef.current;
    const titleNow = titleRef.current;
    const iconNow = iconRef.current;
    const coverNow = coverRef.current;
    const tagsNow = tagsRef.current;
    const aliasesNow = aliasesRef.current;
    const effectiveBody = currentEffectiveBody();
    const frontmatter: Record<string, unknown> = {};
    if (titleNow.trim() && titleNow.trim() !== base.title) frontmatter.title = titleNow.trim();
    const addedTags = tagsNow.filter((tag) => !base.tags.includes(tag));
    const removedTags = base.tags.filter((tag) => !tagsNow.includes(tag));
    if (addedTags.length) frontmatter.add_tags = addedTags;
    if (removedTags.length) frontmatter.remove_tags = removedTags;
    const addedAliases = aliasesNow.filter((alias) => !base.aliases.includes(alias));
    const removedAliases = base.aliases.filter((alias) => !aliasesNow.includes(alias));
    if (addedAliases.length) frontmatter.add_aliases = addedAliases;
    if (removedAliases.length) frontmatter.remove_aliases = removedAliases;
    if (coverNow.trim() !== base.cover) frontmatter.cover = coverNow.trim() ? coverNow.trim() : null;
    if (iconNow.trim() !== base.icon) frontmatter.icon = iconNow.trim() ? iconNow.trim() : null;
    const payload: {
      frontmatter?: Record<string, unknown>;
      body?: string;
      expected_hash?: string;
    } = {};
    if (Object.keys(frontmatter).length > 0) payload.frontmatter = frontmatter;
    if (effectiveBody !== base.body) payload.body = effectiveBody;
    if (!overwrite && base.hash) payload.expected_hash = base.hash;
    if (!payload.frontmatter && payload.body === undefined) return null;
    return payload;
  }

  function sendKeepaliveSave() {
    if (!computeDirtyRef.current() || conflictRef.current) return;
    const payload = buildSavePayload(false);
    if (!payload) return;
    const body = JSON.stringify(payload);
    // The in-flight save already carries exactly this payload (and is
    // itself keepalive); a newer payload must still go out on pagehide
    // even while a save is in flight, or the last edits are lost.
    if (savingRef.current && inFlightPayloadRef.current === body) return;
    if (new Blob([body]).size > 60000) return;
    const path = notePathRef.current;
    keepalivePayloadRef.current = body;
    void fetch(`/api/note/${encodePath(path)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body,
      keepalive: true,
    }).catch(() => undefined);
  }

  async function saveOnce(overwrite: boolean): Promise<boolean> {
    const payload = buildSavePayload(overwrite);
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
    inFlightHashRef.current = baselineRef.current.hash;
    inFlightPayloadRef.current = payloadJson;
    try {
      const updated = await apiClient.patchNote(path, payload, {
        keepalive: new Blob([payloadJson]).size <= 60000,
      });
      if (notePathRef.current !== path) return true;
      ownSavedHashRef.current = updated.content_hash ?? "";
      setBaselineSnapshot(snapshotFromNote(updated));
      onSaved(updated);
      setConflict(false);
      retryDelayRef.current = 1000;
      setSaveState(computeDirty() ? "dirty" : "saved");
      onToast(tr(lang, "已保存", "Saved"), "success");
      return true;
    } catch (err) {
      if (notePathRef.current !== path) return true;
      // A newer keepalive payload already superseded this save on
      // pagehide; its CAS win makes this 409 expected, not a conflict.
      if (
        err instanceof ApiError &&
        err.status === 409 &&
        keepalivePayloadRef.current !== null &&
        keepalivePayloadRef.current !== payloadJson
      ) {
        return true;
      }
      if (err instanceof ApiError && err.status === 409) {
        setConflict(true);
        setSaveState("error");
      } else {
        setSaveState("error");
        retryDelayRef.current = Math.min(retryDelayRef.current * 2, 30000);
        setErrorNonce((value) => value + 1);
        onToast(err instanceof Error ? err.message : tr(lang, "保存失败", "Save failed"), "error");
      }
      return false;
    } finally {
      inFlightHashRef.current = null;
      if (inFlightPayloadRef.current === payloadJson) inFlightPayloadRef.current = null;
      // The superseding-keepalive exemption only applies to the save
      // that was in flight when it was sent.
      keepalivePayloadRef.current = null;
    }
  }

  async function save(overwrite = false): Promise<boolean> {
    if (savingRef.current && savePromiseRef.current) {
      pendingSaveRef.current = true;
      if (overwrite) pendingOverwriteRef.current = true;
      return savePromiseRef.current;
    }
    savingRef.current = true;
    const promise = (async () => {
      let ok = await saveOnce(overwrite);
      while (ok && pendingSaveRef.current && computeDirty()) {
        const nextOverwrite = pendingOverwriteRef.current;
        pendingSaveRef.current = false;
        pendingOverwriteRef.current = false;
        ok = await saveOnce(nextOverwrite);
      }
      pendingSaveRef.current = false;
      pendingOverwriteRef.current = false;
      return ok;
    })().finally(() => {
      savingRef.current = false;
      savePromiseRef.current = null;
    });
    savePromiseRef.current = promise;
    return promise;
  }

  async function flush(): Promise<boolean> {
    if (savingRef.current && savePromiseRef.current) {
      const ok = await savePromiseRef.current;
      if (!ok) return false;
    }
    for (let attempt = 0; attempt < 5; attempt += 1) {
      if (!computeDirty()) return true;
      if (conflictRef.current) return false;
      const ok = await save();
      if (!ok) return false;
    }
    return !computeDirty();
  }

  flushRef.current = flush;
  computeDirtyRef.current = computeDirty;
  sendKeepaliveRef.current = sendKeepaliveSave;
  useEffect(() => {
    onRegisterFlush?.(() => flushRef.current());
    return () => onRegisterFlush?.(null);
  }, [onRegisterFlush]);

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!computeDirtyRef.current()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    const onPageHide = () => {
      sendKeepaliveRef.current();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, []);

  useEffect(() => {
    return () => {
      void flushRef.current();
    };
  }, []);
  useEffect(() => {
    if (!dirty || conflict) return;
    if (savingRef.current) return;
    const delay = saveState === "error" ? retryDelayRef.current : 1600;
    const timer = window.setTimeout(() => {
      void save();
    }, delay);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty, title, tags, aliases, cover, icon, body, baseline, saveState, conflict, errorNonce]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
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
      if (target?.tagName === "TEXTAREA" || target?.tagName === "INPUT") return;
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
    const cursor = textarea.selectionStart;
    const before = textarea.value.slice(0, cursor);
    const wiki = before.match(/(!?)\[\[([^\]\n]*)$/);
    if (wiki) {
      setCompletion({
        start: cursor - wiki[0].length,
        end: cursor,
        query: wiki[2],
        embed: wiki[1] === "!",
        tagMode: false,
        x,
        y: y + 18,
      });
      return;
    }
    const tag = before.match(/(?:^|\s)#([^\s#]*)$/);
    if (tag) {
      const query = tag[1];
      setCompletion({
        start: cursor - query.length - 1,
        end: cursor,
        query,
        embed: false,
        tagMode: true,
        x,
        y: y + 18,
      });
      return;
    }
    setCompletion(null);
  }

  function insertCompletion(value: string) {
    if (!completion) return;
    const textarea = sourceRef.current;
    if (!textarea) return;
    const current = textarea.value;
    const next = `${current.slice(0, completion.start)}${value}${current.slice(completion.end)}`;
    applyDiscreteBody(next);
    const cursor = completion.start + value.length;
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
    : `/api/asset/${encodePath(cover)}`;

  function insertFullSourceText(text: string) {
    const textarea = sourceRef.current;
    if (!textarea) return;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const next = `${textarea.value.slice(0, start)}${text}${textarea.value.slice(end)}`;
    applyDiscreteBody(next);
    const caret = start + text.length;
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
    if (effectiveSource) {
      clearSourceUndo();
      setCompletion(null);
      setSourceMode(false);
      setGuardOverride(true);
    }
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
  const hasCover = prefs.showCover && cover.trim() !== "";
  const coverEditor = coverEditOpen && (
    <AnchoredPortal
      className="cover-edit"
      role="dialog"
      ariaLabel={tr(lang, "封面", "Cover")}
      align={hasCover ? "end" : "start"}
      alignOffset={hasCover ? -16 : 0}
      onAnchorLost={() => setCoverEditOpen(false)}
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
        className="cover-edit-input"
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
        <div className="cover-edit-list">
          {attachments
            .filter((item) => item.kind === "image")
            .slice(0, 8)
            .map((item) => (
              <button
                key={item.path}
                type="button"
                className="cover-edit-item mono"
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
      <div className="cover-edit-actions">
        <button
          type="button"
          className="btn btn-primary btn-xs"
          onClick={() => {
            setCover(coverDraft.trim());
            setCoverEditOpen(false);
          }}
        >
          {tr(lang, "确定", "Apply")}
        </button>
        <button type="button" className="btn btn-ghost btn-xs" onClick={() => setCoverEditOpen(false)}>
          {tr(lang, "取消", "Cancel")}
        </button>
      </div>
    </AnchoredPortal>
  );

  return (
    <div className="editor-view">
      <div className={cn("page-actions", (dirty || sourceMode || saveState === "error") && "pinned")}>
        <button
          type="button"
          className={cn("btn btn-ghost btn-xs", propsOpen && "active")}
          onClick={() => setPropsOpen((v) => !v)}
          aria-expanded={propsOpen}
        >
          <SlidersHorizontal className="size-3.5" />
          {tr(lang, "属性", "Properties")}
        </button>
        <button type="button" className="btn btn-ghost btn-xs" onClick={onOpenHistory}>
          <History className="size-3.5" />
          {tr(lang, "历史", "History")}
        </button>
        <button
          type="button"
          className={cn("btn btn-ghost btn-xs", effectiveSource && "active")}
          aria-pressed={effectiveSource}
          onClick={() => {
            clearSourceUndo();
            setCompletion(null);
            if (effectiveSource) {
              setGuardOverride(true);
              setSourceMode(false);
            } else {
              setSourceMode(true);
            }
          }}
        >
          <FileCode2 className="size-3.5" />
          {effectiveSource ? tr(lang, "块编辑", "Blocks") : tr(lang, "源码模式", "Source")}
        </button>
        {onToggleRight && (
          <button
            type="button"
            className={cn("btn btn-ghost btn-xs", rightOpen && "active")}
            onClick={onToggleRight}
            aria-pressed={!!rightOpen}
            aria-expanded={!!rightOpen}
          >
            <PanelRight className="size-3.5" />
            {tr(lang, "右侧面板", "Right panel")}
          </button>
        )}
        {saveState === "error" && !conflict && (
          <button type="button" className="btn btn-outline btn-xs save-retry" onClick={() => void save()}>
            {tr(lang, "重试保存", "Retry save")}
          </button>
        )}
      </div>

      <div className="editor-scroll" data-scroll-restoration-id="editor-scroll">
        {hasCover && (
          <div className="cover">
            {coverPreset ? (
              <div className="cover-preset-bg" style={{ background: coverPreset.background }} aria-hidden="true" />
            ) : (
              <img src={coverSrc} alt="" onError={(e) => ((e.target as HTMLImageElement).style.display = "none")} />
            )}
            <div className="cover-actions">
              <button
                type="button"
                className="btn btn-xs"
                onClick={() => {
                  setCoverDraft(cover);
                  setCoverEditOpen((v) => !v);
                }}
              >
                {tr(lang, "更换封面", "Change cover")}
              </button>
              <button type="button" className="btn btn-xs" onClick={() => setCover("")}>
                {tr(lang, "移除", "Remove")}
              </button>
            </div>
            {coverEditor}
          </div>
        )}
        <article
          className={cn("editor-page", hasCover && "has-cover")}
          style={{ maxWidth: prefs.pageWidth === "narrow" ? 680 : prefs.pageWidth === "wide" ? 920 : 780 }}
        >
          {!hasCover && prefs.showCover && (
            <div className="cover-add-wrap">
              <button
                type="button"
                className="btn btn-ghost btn-xs cover-add"
                onClick={() => {
                  setCoverDraft(cover);
                  setCoverEditOpen((v) => !v);
                }}
              >
                <ImagePlus className="size-3.5" />
                {tr(lang, "添加封面", "Add cover")}
              </button>
              {coverEditor}
            </div>
          )}

          <div className="editor-head">
            <div className="page-icon">
              <button
                type="button"
                className="page-icon-input page-icon-button"
                aria-label={tr(lang, "页面图标", "Page icon")}
                aria-expanded={iconEditOpen}
                title={tr(lang, "更换图标", "Change icon")}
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
                >
                  <EmojiPicker
                    lang={lang}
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
              className="title-input"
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
            />
          </div>
          <button
            type="button"
            className="props-toggle"
            aria-expanded={propsOpen}
            aria-controls="page-props"
            onClick={() => setPropsOpen((v) => !v)}
          >
            <SlidersHorizontal className="size-3.5" />
            <span>{tr(lang, "属性 · 别名 / 标签 / 源文件", "Properties · aliases / tags / source")}</span>
            <ChevronRight className="size-3.5 props-toggle-chev" />
          </button>
          {propsOpen && (
            <div className="props" id="page-props">
              <div className="prop-row">
                <span className="prop-label">
                  <AtSign className="size-3.5" />
                  {tr(lang, "别名", "Aliases")}
                </span>
                <div className="prop-values">
                  {aliases.length === 0 && (
                    <span className="prop-empty">{tr(lang, "暂无别名", "No aliases")}</span>
                  )}
                  {aliases.map((alias) => (
                    <span key={alias} className="tag-chip alias-chip">
                      <button
                        type="button"
                        className="alias-copy"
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
                      <button type="button" onClick={() => setAliases((list) => list.filter((item) => item !== alias))} aria-label={tr(lang, "移除别名", "Remove alias")}>
                        <X className="size-3" />
                      </button>
                    </span>
                  ))}
                  <input
                    className="prop-input prop-add"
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
              <div className="prop-row">
                <span className="prop-label">
                  <Tag className="size-3.5" />
                  {tr(lang, "标签", "Tags")}
                </span>
                <div className="prop-values">
                  {tags.map((tag) => (
                    <span key={tag} className="tag-chip">
                      <button type="button" className="alias-copy" onClick={() => onOpenTag(tag)}>
                        #{tag}
                      </button>
                      <button type="button" onClick={() => setTags((list) => list.filter((item) => item !== tag))} aria-label={tr(lang, "移除标签", "Remove tag")}>
                        <X className="size-3" />
                      </button>
                    </span>
                  ))}
                  <input
                    className="prop-input prop-add"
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
              <div className="prop-row">
                <span className="prop-label">
                  <FileText className="size-3.5" />
                  {tr(lang, "源文件", "Source file")}
                </span>
                <div className="prop-values">
                  <span className="mono prop-path">{note.path}</span>
                  <button
                    type="button"
                    className="prop-copy"
                    title={tr(lang, "复制路径", "Copy path")}
                    aria-label={tr(lang, "复制路径", "Copy path")}
                    onClick={() => {
                      void navigator.clipboard?.writeText(note.path).then(
                        () => onToast(tr(lang, "已复制源文件路径", "Source path copied"), "success"),
                        () => onToast(tr(lang, "无法访问剪贴板", "Clipboard unavailable"), "error"),
                      );
                    }}
                  >
                    <Copy className="size-3.5" />
                  </button>
                </div>
              </div>
              <div className="prop-row">
                <span className="prop-label">
                  <Clock className="size-3.5" />
                  {tr(lang, "更新时间", "Updated")}
                </span>
                <div className="prop-values">
                  <span
                    className="prop-time"
                    title={`created ${note.created ?? ""} · updated ${note.updated ?? ""}`}
                  >
                    {formatDisplay(note.updated, prefs)}（{formatDateTime(note.updated, prefs)}）
                    {" · "}
                    {tr(lang, "创建于", "Created")} {formatDate(note.created, prefs)}
                  </span>
                </div>
              </div>
            </div>
          )}
          <div className="props-sep" aria-hidden="true" />
          {guarded && (
            <Alert className="guard-banner my-3.5 mb-1 [display:flex] flex-wrap items-center gap-x-3 gap-y-2">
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
                onClick={() => { clearSourceUndo(); setCompletion(null); setGuardOverride(true); setSourceMode(false); }}
              >
                {tr(lang, "仍用块编辑", "Use block editor anyway")}
              </Button>
            </Alert>
          )}
          {effectiveSource ? (
            <textarea
              ref={sourceRef}
              className="source-editor"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              onMouseUp={(e) => detectCompletion(e)}
              onKeyUp={(e) => detectCompletion(e)}
              spellCheck={prefs.spellcheck}
              aria-label={tr(lang, "Markdown 源码", "Markdown source")}
            />
          ) : (
            <Suspense fallback={<div className="tiptap-wrap" style={{ minHeight: 240 }} />}>
            <TiptapEditor
              lang={lang}
              prefs={prefs}
              notePath={note.path}
              value={body}
              allNotes={allNotes}
              attachments={attachments}
              onChange={setBody}
              onWiki={onWiki}
              onOpenTag={onOpenTag}
              isWikiResolved={isWikiResolved}
              uploadFiles={async (files) => {
                const result = await apiClient.uploadAttachments(files);
                return result.files?.map((file) => file.path) ?? [result.path];
              }}
              onToast={onToast}
            />
            </Suspense>
          )}

          {(note.backlinks?.length ?? 0) > 0 && (
            <div className="backlinks-inline">
              <h3>{tr(lang, "反向链接", "Backlinks")}</h3>
              {note.backlinks.map((source) => (
                <button key={source} type="button" className="backlink-item" onClick={() => onOpenNote(source)}>
                  <span className="backlink-icon">↗</span>
                  <span className="mono">{source}</span>
                </button>
              ))}
            </div>
          )}
        </article>
      </div>

      {isNarrow && effectiveSource && (
        <BodyPortal>
        <div
          className="source-symbolbar"
          role="toolbar"
          aria-label={tr(lang, "Markdown 符号", "Markdown symbols")}
          style={{ bottom: symbolBarBottom }}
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
          className="completion-menu"
          style={{ left: `clamp(8px, ${completion.x}px, calc(100vw - 288px))`, top: `clamp(8px, ${completion.y}px, calc(100dvh - 248px))` }}
          onMouseDown={(event) => event.preventDefault()}
        >
          {completion.tagMode && (
            <>
              {completionCandidates.tags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  className="menu-item"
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
                    className="menu-item"
                    onClick={() => insertCompletion(`#${completion.query} `)}
                  >
                    {tr(lang, `创建标签 #${completion.query}`, `Create tag #${completion.query}`)}
                  </button>
                )}
              {completionCandidates.tags.length === 0 && !completion.query && (
                <div className="muted-text p-2">{tr(lang, "还没有标签", "No tags yet")}</div>
              )}
            </>
          )}
          {!completion.tagMode && completionCandidates.notes.map((candidate) => (
            <button
              key={candidate.path}
              type="button"
              className="menu-item"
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
                className="menu-item"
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
                className="menu-item"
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
        title={tr(lang, "笔记已在别处修改", "This note changed elsewhere")}
        onClose={() => setConflict(false)}
        footer={
          <>
            <button type="button" className="btn btn-outline" onClick={() => { setConflict(false); onReload(); }}>
              {tr(lang, "载入最新内容", "Load latest")}
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => {
                setConflict(false);
                void save(true);
              }}
            >
              {tr(lang, "用当前内容覆盖", "Overwrite with mine")}
            </button>
          </>
        }
      >
        <p className="text-sm text-[var(--muted-foreground)]">
          {tr(
            lang,
            "这篇笔记在你编辑期间被其他程序或窗口修改了。你可以先载入最新内容，或选择用当前编辑内容覆盖。",
            "The note was changed by another program or window while you were editing. Load the latest version, or overwrite it with your edits.",
          )}
        </p>
      </Modal>
    </div>
  );
}

export function EditorEmpty({ lang }: { lang: Lang }) {
  return (
    <div className="editor-empty">
      <h2>{tr(lang, "选择一篇笔记开始编辑", "Choose a note to start editing")}</h2>
      <p>{tr(lang, "或者从搜索面板新建一篇。", "Or create a new note from the search palette.")}</p>
    </div>
  );
}

