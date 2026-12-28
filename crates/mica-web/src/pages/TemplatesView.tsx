import { useVaultContext, useNavigationContext } from "@/app/context";
import { usePreferences, useTranslation } from "@/app/preferences";
import { useToast } from "@/lib/toast";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  Braces,
  ChevronLeft,
  Clipboard,
  Copy,
  Eye,
  FileText,
  LayoutTemplate,
  MoreHorizontal,
  PenLine,
  Plus,
  Search,
  Tag,
  Trash2,
} from "lucide-react";
import { apiClient } from "@/lib/api";
import type { TemplateDetail, TemplateInfo } from "@/lib/types";
import { tr } from "@/lib/i18n";
import { formatDisplay } from "@/lib/format";
import { cn } from "@/lib/utils";
import { emptyStateClass } from "@/lib/homeEditorClasses";
import { errorMessage } from "@/lib/errorMessage";
import {
  buildTemplateContent,
  duplicateTemplateName,
  extractTemplateVars,
  hasUnclosedTemplateVar,
  isKnownTemplateVar,
  parseTemplateContent,
  resolveTemplateVars,
  sanitizeTemplateFileName,
  TEMPLATE_CLIPBOARD_MARK,
  TEMPLATE_CURSOR_MARK,
  TEMPLATE_VAR_GROUPS,
  type ParsedTemplate,
  type TemplateFields,
} from "@/lib/templateFields";
import { EmojiPicker } from "@/components/EmojiPicker";
import { NewNoteModal } from "@/components/NewNoteModal";
import { Segmented } from "@/components/ui";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  DelayedSkeleton,
  SampleLinesSkeleton,
  TemplatesSkeleton,
  useDelayedSkeleton,
} from "@/components/LoadingSkeleton";
import "./templates.scss";
import { Button } from "@/components/ui/button";

// Tailwind utilities migrated from templates.scss (SCSS batch 4).
// Shared skin classes (.btn/.badge/.utility/.tpl-preview/...) still
// live in the global SCSS partials; those unlayered rules outrank
// layered utilities, so template-specific overrides of them carry
// `!` until the global partials migrate too.
const VAR_CHIP =
  "mono whitespace-nowrap rounded-[5px] px-1 text-[0.92em] font-semibold text-[#6a4ae0] bg-[rgba(124,92,255,0.13)] dark:text-[#b3a1ff] dark:bg-[rgba(124,92,255,0.22)]";
// Dark unknown keeps the purple wash: html[data-theme="dark"]
// .tpl-var-chip outspecified .tpl-var-chip.unknown for background.
const VAR_CHIP_UNKNOWN =
  "text-[#c22e2e] bg-[rgba(224,62,62,0.11)] dark:text-[#f28b8b] dark:bg-[rgba(124,92,255,0.22)]";
const HL_BACK =
  "pointer-events-none absolute inset-0 m-0 overflow-hidden whitespace-pre-wrap [word-break:break-word] text-foreground";
const HL_INPUT =
  "relative m-0 w-full resize-none border-0 bg-transparent p-0 text-transparent caret-foreground outline-none selection:bg-[rgba(35,131,226,0.28)] placeholder:text-muted-foreground placeholder:opacity-50";
const HL_VAR =
  "rounded bg-[rgba(124,92,255,0.16)] text-[#5b3df0] shadow-[0_0_0_1px_rgba(124,92,255,0.22)] dark:bg-[rgba(124,92,255,0.28)] dark:text-[#c4b5fd] dark:shadow-[0_0_0_1px_rgba(124,92,255,0.35)]";
// Same dark-specificity quirk as VAR_CHIP_UNKNOWN, shadow included.
const HL_VAR_UNKNOWN =
  "bg-[rgba(224,62,62,0.13)] text-[#c22e2e] shadow-[0_0_0_1px_rgba(224,62,62,0.3)] dark:bg-[rgba(124,92,255,0.28)] dark:text-[#f28b8b] dark:shadow-[0_0_0_1px_rgba(124,92,255,0.35)]";
const PATTERN_TEXT =
  "font-[family-name:var(--editor-font-family)] text-[29px] leading-[1.3] font-[750] tracking-[-0.015em] max-md:text-[24px]";
const BODY_TEXT = "mono text-[13.5px] leading-[1.85] max-md:text-[14px]";
const RAIL_CARD =
  "overflow-hidden rounded-[14px] border border-border bg-card shadow-(--shadow-sm)";
const RAIL_HEAD =
  "flex items-center gap-[7px] border-b border-border bg-muted px-[15px] py-[11px] text-[12.5px]";
const RAIL_HEAD_TITLE = "flex items-center gap-[6px] font-[650] whitespace-nowrap";
const RAIL_HEAD_HINT = "truncate text-[11.5px] text-muted-foreground";
const META =
  "text-[12px] whitespace-nowrap text-muted-foreground tabular-nums max-xl:hidden";
const TOP_ACT_BTN = "btn h-9! px-4!";
const FOOT_BTN = "btn h-[34px]! flex-none max-md:h-10!";
const ERROR_BOX =
  "mb-[14px] animate-[blur-fade_0.25s_both] rounded-[9px] border border-[color:rgba(224,62,62,0.4)] bg-[rgba(224,62,62,0.08)] px-3 py-[9px] text-[13px] leading-[1.55] text-[#c22e2e] motion-reduce:animate-none dark:text-[#f28b8b]";

/**
 * Template management, synced to docs/design/ui-design.html
 * (renderTemplatesPage / renderTemplateEditorPage): the gallery is a
 * proof-sheet wall — each card shows the note it would create today —
 * and editing happens on a writable proof sheet with a proof rail
 * (generated note / blanks left / variable palette), not in a dialog.
 */

/** Inline text with {{variables}} as chips; unknown variables marked. */
function VarChips({ text }: { text: string }) {
  const parts = text.split(/(\{\{[^}\n]*\}\})/g);
  return (
    <>
      {parts.map((part, index) =>
        /^\{\{[^}\n]*\}\}$/.test(part) ? (
          <span key={index} className={cn(VAR_CHIP, !isKnownTemplateVar(part) && VAR_CHIP_UNKNOWN)}>
            {part}
          </span>
        ) : (
          <Fragment key={index}>{part}</Fragment>
        ),
      )}
    </>
  );
}

/** Proof skeleton lines: first six non-empty lines, blanks as chips. */
function TemplateSkeletonLines({ body }: { body: string }) {
  const { lang } = useTranslation();
  const lines = body
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .slice(0, 6);
  if (!lines.length) {
    return <div className="text-[13px] text-muted-foreground">{tr(lang, "正文骨架是空的", "The body skeleton is empty")}</div>;
  }
  return (
    <div className="text-[13px] leading-[1.75] text-foreground">
      {lines.map((line, index) => {
        const text = line.trim();
        const heading = text.match(/^#{1,3}\s+(.*)$/);
        if (heading) {
          return (
            <div key={index} className="mt-[5px] truncate text-[13.5px] font-bold first:mt-0">
              <VarChips text={heading[1]} />
            </div>
          );
        }
        const task = text.match(/^- \[[ xX]\]\s?(.*)$/);
        if (task) {
          return (
            <div key={index} className="truncate">
              <span className="mr-[6px] inline-block size-3 rounded-[3.5px] border-[1.5px] border-[color:var(--border-strong)] bg-card align-[-1.5px]" aria-hidden="true" />
              <VarChips text={task[1]} />
            </div>
          );
        }
        if (text.startsWith("- ")) {
          return (
            <div key={index} className="truncate">
              · <VarChips text={text.slice(2)} />
            </div>
          );
        }
        if (text.startsWith("> ")) {
          return (
            <div key={index} className="truncate border-l-2 border-l-[color:var(--border-strong)] pl-2 text-muted-foreground">
              <VarChips text={text.slice(2)} />
            </div>
          );
        }
        return (
          <div key={index} className="truncate">
            <VarChips text={text} />
          </div>
        );
      })}
    </div>
  );
}

type TemplateDraft = { name: string; fields: TemplateFields };
type EditingTemplate = {
  name: string;
  isNew: boolean;
  parsed: ParsedTemplate;
  fields: TemplateFields;
  initial: TemplateDraft;
  restoredDraft: boolean;
};

const draftKey = (name: string, isNew: boolean) =>
  `mica.templateDraft.v1.${isNew ? "__new__" : name}`;

function loadTemplateDraft(name: string, isNew: boolean): TemplateDraft | null {
  try {
    const raw = localStorage.getItem(draftKey(name, isNew));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as TemplateDraft;
    if (!parsed.fields || typeof parsed.fields.body !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

type CompletionState = {
  field: "pattern" | "body";
  from: number;
  query: string;
  sel: number;
};

const ALL_VARS = TEMPLATE_VAR_GROUPS.flatMap((group) => group.vars);

export function TemplatesView() {
  const vault = useVaultContext();
  const navigation = useNavigationContext();
  const { templates } = vault;
  const { lang, prefs } = usePreferences();
  const onOpenNote = navigation.openNote;
  const onToast = useToast();
  const [bodies, setBodies] = useState<Record<string, string>>({});
  const loading = !vault.collectionReady.templates;
  const showSkeleton = useDelayedSkeleton(loading && templates.length === 0);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<EditingTemplate | null>(null);
  const [mobilePane, setMobilePane] = useState<"edit" | "preview">("edit");
  const [completion, setCompletion] = useState<CompletionState | null>(null);
  const [pickerPreset, setPickerPreset] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [tagInput, setTagInput] = useState("");
  const [iconPickerOpen, setIconPickerOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [insertedVar, setInsertedVar] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const patternRef = useRef<HTMLInputElement>(null);
  const patternBackRef = useRef<HTMLPreElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const bodyBackRef = useRef<HTMLPreElement>(null);
  const lastFieldRef = useRef<"body" | "pattern">("body");

  // Card bodies are per-template detail, outside the vault
  // collection; refetch them whenever the collection is replaced
  // (a save keeps the same names, so identity, not names, is the key).
  useEffect(() => {
    if (templates.length === 0) {
      setBodies({});
      return;
    }
    let cancelled = false;
    void Promise.allSettled(templates.map((item) => apiClient.template(item.name))).then((results) => {
      if (cancelled) return;
      const next: Record<string, string> = {};
      results.forEach((result, index) => {
        if (result.status === "fulfilled") {
          next[templates[index].name] = parseTemplateContent(result.value.content).body;
        }
      });
      setBodies(next);
    });
    return () => {
      cancelled = true;
    };
  }, [templates]);

  const templatesError = vault.collectionError.templates;
  const reportedError = useRef<Error | null>(null);
  useEffect(() => {
    if (templatesError && reportedError.current !== templatesError) {
      reportedError.current = templatesError;
      onToast(errorMessage(templatesError, "Templates unavailable"), "error");
    }
  }, [templatesError, onToast]);

  // Draft persistence: leaving and coming back loses nothing. A draft
  // equal to the saved template is no draft at all.
  useEffect(() => {
    if (!editing) return;
    const key = draftKey(editing.initial.name, editing.isNew);
    const current: TemplateDraft = { name: editing.name, fields: editing.fields };
    try {
      if (JSON.stringify(current) === JSON.stringify(editing.initial)) {
        localStorage.removeItem(key);
      } else {
        localStorage.setItem(key, JSON.stringify(current));
      }
    } catch {
      // storage may be unavailable; the draft stays in memory
    }
  }, [editing]);

  function startEditing(name: string, isNew: boolean, parsed: ParsedTemplate, fallback: TemplateFields) {
    const initial: TemplateDraft = { name, fields: fallback };
    const draft = loadTemplateDraft(name, isNew);
    const restored = !!draft && JSON.stringify(draft) !== JSON.stringify(initial);
    setEditing({
      name: restored ? draft.name : name,
      isNew,
      parsed,
      fields: restored ? draft.fields : fallback,
      initial,
      restoredDraft: restored,
    });
    setMobilePane("edit");
    setCompletion(null);
    setTagInput("");
    setIconPickerOpen(false);
    setSaveError(null);
    lastFieldRef.current = "body";
    // Desktop new template: focus the name, like the design. Phones
    // would pop the keyboard over the sheet, so they skip it.
    if (isNew && window.innerWidth > 767) {
      window.setTimeout(() => nameRef.current?.focus(), 40);
    }
  }

  function openEdit(tpl: TemplateInfo) {
    void apiClient
      .template(tpl.name)
      .then((detail: TemplateDetail) => {
        const parsed = parseTemplateContent(detail.content);
        startEditing(detail.name, false, parsed, {
          icon: parsed.icon || detail.icon || "",
          titleFormat: parsed.titleFormat || detail.title_format || "",
          description: parsed.description || detail.description || "",
          tags: parsed.tags.length ? parsed.tags : detail.tags,
          body: parsed.body,
        });
      })
      .catch((err) => onToast(errorMessage(err, "Template unavailable"), "error"));
  }

  function openNew() {
    const parsed = parseTemplateContent("");
    startEditing("", true, parsed, {
      icon: "📝",
      titleFormat: "{{date}} ",
      description: "",
      tags: [],
      body: "## {{cursor}}\n\n- [ ] ",
    });
  }

  function patchFields(patch: Partial<TemplateFields>) {
    setSaveError(null);
    setEditing((current) => (current ? { ...current, fields: { ...current.fields, ...patch } } : current));
  }

  function duplicate(tpl: TemplateInfo) {
    const name = duplicateTemplateName(
      templates.map((item) => item.name),
      tpl.name,
      lang,
    );
    void apiClient
      .copyTemplate(tpl.name, name)
      .then(() => {
        void vault.invalidateData(["templates"]);
        onToast(tr(lang, `已复制模板「${name}」`, `Duplicated template “${name}”`), "success");
      })
      .catch((err) => onToast(errorMessage(err, "Copy failed"), "error"));
  }

  function remove(tpl: TemplateInfo) {
    void apiClient
      .deleteTemplate(tpl.name)
      .then(() => {
        void vault.invalidateData(["templates"]);
        onToast(
          tr(
            lang,
            `已删除模板「${tpl.name}」，已创建的笔记不受影响`,
            `Deleted template “${tpl.name}” — notes already created are unaffected`,
          ),
          "success",
        );
      })
      .catch((err) => onToast(errorMessage(err, "Delete failed"), "error"));
  }

  const visibleTemplates = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return templates;
    return templates.filter((tpl) =>
      [tpl.name, tpl.description ?? "", tpl.title_format ?? "", ...tpl.tags]
        .join(" ")
        .toLowerCase()
        .includes(q),
    );
  }, [templates, query]);

  if (editing) {
    const { fields } = editing;
    const generatedTitle =
      resolveTemplateVars(fields.titleFormat, lang, editing.name)
        .split(TEMPLATE_CURSOR_MARK)
        .join("")
        .trim() ||
      editing.name ||
      tr(lang, "无标题", "Untitled");
    const generatedFile = `${sanitizeTemplateFileName(generatedTitle)}.md`;
    const previewContext = { filename: generatedFile, folder: "", clipboardMark: true };
    // Empty task items ("- [ ]") are not GFM tasks without text; give
    // them a zero-width space so the proof shows the checkbox.
    const preview = resolveTemplateVars(fields.body, lang, generatedTitle, previewContext).replace(
      /^(\s*[-*] \[[ xX]\])\s*$/gm,
      "$1 \u200b",
    );
    const usedVars = extractTemplateVars(`${fields.titleFormat}\n${fields.body}`);
    const dirty =
      editing.restoredDraft ||
      JSON.stringify({ name: editing.name, fields }) !== JSON.stringify(editing.initial);
    const existingInfo = editing.isNew
      ? null
      : (templates.find((tpl) => tpl.name === editing.initial.name) ?? null);

    const save = () => {
      if (saving) return;
      const fail = (message: string, focus: () => void) => {
        setSaveError(message);
        focus();
      };
      if (!editing.name.trim()) {
        fail(tr(lang, "模板名称不能为空", "Template name cannot be empty"), () => nameRef.current?.focus());
        return;
      }
      if (/[/\\]/.test(editing.name)) {
        fail(tr(lang, "名字里不能有 / 或 \\", "The name cannot contain / or \\"), () =>
          nameRef.current?.focus(),
        );
        return;
      }
      if (
        editing.isNew &&
        templates.some((tpl) => tpl.name.toLowerCase() === editing.name.trim().toLowerCase())
      ) {
        fail(
          tr(lang, `已有同名模板「${editing.name.trim()}」，换个名字。`, `A template named “${editing.name.trim()}” already exists — pick another name.`),
          () => nameRef.current?.focus(),
        );
        return;
      }
      if (hasUnclosedTemplateVar(fields.titleFormat) || hasUnclosedTemplateVar(fields.body)) {
        fail(
          tr(lang, "有变量没有写完：{{ 后面缺 }}，补全后才能保存。", "A variable is unfinished: {{ is missing its }}."),
          () => bodyRef.current?.focus(),
        );
        return;
      }
      const content = editing.parsed.malformed
        ? fields.body
        : buildTemplateContent(editing.parsed, fields);
      setSaving(true);
      const action = editing.isNew
        ? apiClient.createTemplate({ name: editing.name.trim(), content })
        : apiClient.updateTemplate(editing.initial.name, { content });
      void action
        .then(() => {
          try {
            localStorage.removeItem(draftKey(editing.initial.name, editing.isNew));
          } catch {
            // ignore
          }
          const savedName = editing.name.trim();
          setEditing(null);
          void vault.invalidateData(["templates"]);
          onToast(
            editing.isNew
              ? tr(lang, `已创建模板「${savedName}」`, `Created template “${savedName}”`)
              : tr(lang, `已保存模板「${savedName}」`, `Saved template “${savedName}”`),
            "success",
          );
        })
        .catch((err) => onToast(errorMessage(err, "Save failed"), "error"))
        .finally(() => setSaving(false));
    };

    const commitTags = (raw: string) => {
      const parts = raw
        .split(/[,，]/)
        .map((part) => part.trim().replace(/^#/, ""))
        .filter(Boolean);
      if (parts.length) {
        patchFields({ tags: [...new Set([...fields.tags, ...parts])] });
      }
      setTagInput("");
    };

    // {{ completion: variables insert where you write, filtered by what
    // is typed so far; ↑↓ choose, Enter / Tab insert, Esc closes.
    const completionOptions = completion
      ? ALL_VARS.filter(([code]) => {
          const q = completion.query.toLowerCase();
          return code.toLowerCase().startsWith(`{{${q}`) || code.slice(2).toLowerCase().startsWith(q);
        })
      : [];
    const checkCompletion = (field: "pattern" | "body", value: string, cursor: number) => {
      const before = value.slice(0, cursor);
      const match = before.match(/\{\{([a-zA-Z:+\-0-9]*)$/);
      if (!match) {
        if (completion?.field === field) setCompletion(null);
        return;
      }
      setCompletion({ field, from: cursor - match[0].length, query: match[1], sel: 0 });
    };
    const fieldValue = (field: "pattern" | "body") =>
      field === "pattern" ? fields.titleFormat : fields.body;
    const setFieldValue = (field: "pattern" | "body", value: string) =>
      patchFields(field === "pattern" ? { titleFormat: value } : { body: value });
    const fieldElement = (field: "pattern" | "body") =>
      field === "pattern" ? patternRef.current : bodyRef.current;
    const insertAt = (field: "pattern" | "body", from: number, to: number, text: string) => {
      const value = fieldValue(field);
      setFieldValue(field, value.slice(0, from) + text + value.slice(to));
      setCompletion(null);
      requestAnimationFrame(() => {
        const element = fieldElement(field);
        element?.focus();
        element?.setSelectionRange(from + text.length, from + text.length);
      });
    };
    const insertVariable = (variable: string) => {
      const field = lastFieldRef.current;
      const element = fieldElement(field);
      const start = element?.selectionStart ?? fieldValue(field).length;
      const end = element?.selectionEnd ?? start;
      insertAt(field, start, end, variable);
      setInsertedVar(variable);
      window.setTimeout(() => setInsertedVar((current) => (current === variable ? null : current)), 450);
    };
    const varExample = (code: string): string => {
      if (code === "{{cursor}}") return tr(lang, "光标停在这里", "Cursor lands here");
      if (code === "{{clipboard}}") return tr(lang, "创建时粘贴", "Pasted at creation");
      if (code === "{{folder}}") return tr(lang, "（库根目录）", "(vault root)");
      return resolveTemplateVars(code, lang, generatedTitle, previewContext)
        .split(TEMPLATE_CURSOR_MARK)
        .join("")
        .split(TEMPLATE_CLIPBOARD_MARK)
        .join("");
    };
    const completionKeyDown = (field: "pattern" | "body") => (event: React.KeyboardEvent) => {
      if (!completion || completion.field !== field) {
        if (field === "body" && event.key === "Tab") {
          event.preventDefault();
          const element = bodyRef.current;
          const start = element?.selectionStart ?? fields.body.length;
          const end = element?.selectionEnd ?? start;
          insertAt("body", start, end, "  ");
        }
        return;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const count = completionOptions.length;
        if (count) {
          setCompletion({
            ...completion,
            sel: (completion.sel + (event.key === "ArrowDown" ? 1 : -1) + count) % count,
          });
        }
      } else if (event.key === "Enter" || event.key === "Tab") {
        const option = completionOptions[completion.sel];
        if (option) {
          event.preventDefault();
          const element = fieldElement(field);
          insertAt(field, completion.from, element?.selectionStart ?? completion.from, option[0]);
        }
      } else if (event.key === "Escape") {
        event.preventDefault();
        setCompletion(null);
      }
    };
    const completionBox = (field: "pattern" | "body") => {
      if (!completion || completion.field !== field) return null;
      // The popover hugs the caret line in the body, not the field foot.
      let top: string | undefined;
      if (field === "body") {
        const line = fields.body.slice(0, completion.from).split("\n").length;
        const height = bodyRef.current?.clientHeight ?? 360;
        top = `${Math.min(line * 25 + 4, Math.max(30, height - 120))}px`;
      }
      return (
        <div
          className="absolute inset-x-0 top-[calc(100%+6px)] z-30 max-h-[264px] origin-top-left animate-[pop-in_0.16s_cubic-bezier(0.22,1.15,0.36,1)_both] overflow-y-auto rounded-[11px] border border-[color:var(--border-strong)] bg-popover p-[5px] shadow-(--shadow-lg) [scrollbar-width:thin] motion-reduce:animate-none"
          style={top ? { top } : undefined}
          role="listbox"
          aria-label={tr(lang, "插入变量", "Insert variable")}
        >
          {completionOptions.map(([code, zh, en], index) => (
            <button
              key={code}
              type="button"
              role="option"
              aria-selected={index === completion.sel}
              className={cn(
                "flex min-h-[38px] w-full cursor-pointer items-center gap-2 rounded-[7px] px-[9px] py-1 text-left text-foreground hover:bg-[var(--sidebar-hover)]",
                index === completion.sel && "bg-[var(--sidebar-hover)]",
              )}
              onMouseDown={(event) => {
                event.preventDefault();
                const element = fieldElement(field);
                insertAt(field, completion.from, element?.selectionStart ?? completion.from, code);
              }}
            >
              <code className="mono flex-none text-[12px] font-semibold">{code}</code>
              <span className="text-[12px] text-muted-foreground">{tr(lang, zh, en)}</span>
              <span className="mono ml-auto max-w-[42%] truncate text-[11.5px] text-muted-foreground">{varExample(code)}</span>
            </button>
          ))}
          {completionOptions.length === 0 && (
            <div className="tpl-pick-empty">{tr(lang, "没有匹配的变量", "No matching variables")}</div>
          )}
        </div>
      );
    };
    const highlight = (text: string) =>
      text
        .split(/(\{\{[^}\n]*\}\})/g)
        .map((part, index) =>
          /^\{\{[^}\n]*\}\}$/.test(part) ? (
            <span key={index} className={cn(HL_VAR, !isKnownTemplateVar(part) && HL_VAR_UNKNOWN)}>
              {part}
            </span>
          ) : (
            <Fragment key={index}>{part}</Fragment>
          ),
        );

    const saveLabel = saving
      ? tr(lang, "保存中…", "Saving…")
      : editing.isNew
        ? tr(lang, "创建模板", "Create template")
        : tr(lang, "保存模板", "Save template");

    return (
      <div
        className="mx-auto max-w-[1160px] animate-[blur-fade_0.36s_var(--ease-out)_backwards] px-7 pt-[22px] pb-14 motion-reduce:animate-none max-md:px-[14px] max-md:pt-4 max-md:pb-7"
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
            event.preventDefault();
            save();
          }
        }}
      >
        <div className="mb-4 flex flex-wrap items-center gap-3 max-md:gap-[9px]">
          <Button variant="outline" type="button" className="btn btn-outline tple-back flex-none h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent" onClick={() => setEditing(null)}>
            <ChevronLeft className="size-3.5" />
            {tr(lang, "模板管理", "Templates")}
          </Button>
          <div className="flex min-w-0 flex-[1_1_260px] items-center gap-[10px]">
            <div className="tpl-icon-field">
              <button
                type="button"
                className="grid size-[42px] flex-none cursor-pointer place-items-center rounded-[11px] border border-border bg-card text-[22px] shadow-(--shadow-sm) transition-[translate_0.18s_var(--ease-spring),rotate_0.18s_var(--ease-spring),scale_0.18s_var(--ease-spring),border-color_0.15s] enabled:hover:-translate-y-px enabled:hover:-rotate-2 enabled:hover:border-[color:var(--border-strong)] enabled:active:scale-95"
                disabled={editing.parsed.malformed}
                title={tr(lang, "更换图标", "Change icon")}
                aria-label={tr(lang, "更换图标", "Change icon")}
                onClick={() => setIconPickerOpen((open) => !open)}
              >
                {fields.icon || "📝"}
              </button>
              {iconPickerOpen && (
                <div className="tpl-icon-pop">
                  <EmojiPicker
                    value={fields.icon}
                    onPick={(emoji) => {
                      patchFields({ icon: emoji });
                      setIconPickerOpen(false);
                    }}
                    onRemove={() => {
                      patchFields({ icon: "" });
                      setIconPickerOpen(false);
                    }}
                  />
                </div>
              )}
            </div>
            <div className="min-w-0 flex-1">
              <input
                ref={nameRef}
                className="my-0 -mx-[7px] block w-full rounded-md border-0 bg-transparent px-[7px] py-px text-[17px] leading-[1.3] font-bold text-foreground transition-[background_0.13s] outline-none placeholder:text-muted-foreground placeholder:opacity-55 enabled:hover:bg-[var(--sidebar-hover)] focus:bg-[var(--sidebar-hover)] max-md:text-[16px]"
                value={editing.name}
                disabled={!editing.isNew}
                placeholder={tr(lang, "模板名称", "Template name")}
                aria-label={tr(lang, "模板名称", "Template name")}
                autoComplete="off"
                onChange={(event) => {
                  setSaveError(null);
                  setEditing({ ...editing, name: event.target.value });
                }}
              />
              <input
                className="my-0 -mx-[7px] block w-full rounded-md border-0 bg-transparent px-[7px] py-px text-[12.5px] text-muted-foreground transition-[background_0.13s] outline-none placeholder:text-muted-foreground placeholder:opacity-55 enabled:hover:bg-[var(--sidebar-hover)] focus:bg-[var(--sidebar-hover)] max-md:text-[16px]"
                value={fields.description}
                disabled={editing.parsed.malformed}
                placeholder={tr(lang, "这个模板适合什么场景", "What is this template for")}
                aria-label={tr(lang, "说明", "Description")}
                autoComplete="off"
                onChange={(event) => patchFields({ description: event.target.value })}
              />
            </div>
          </div>
          {editing.restoredDraft ? (
            <span className={META}>{tr(lang, "已恢复上次未保存的草稿", "Restored your unsaved draft")}</span>
          ) : (
            existingInfo && (
              <span className={META}>
                {tr(lang, `使用 ${existingInfo.use_count} 次`, `Used ${existingInfo.use_count} times`)}
                {existingInfo.updated_at &&
                  tr(
                    lang,
                    ` · 更新于 ${formatDisplay(existingInfo.updated_at, prefs)}`,
                    ` · Updated ${formatDisplay(existingInfo.updated_at, prefs)}`,
                  )}
              </span>
            )
          )}
          <div className="flex flex-none items-center gap-2 max-md:hidden">
            {dirty && (
              <Button variant="ghost"
                type="button"
                className={cn("btn btn-ghost h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)]", TOP_ACT_BTN)}
                onClick={() =>
                  setEditing({
                    ...editing,
                    name: editing.initial.name,
                    fields: editing.initial.fields,
                    restoredDraft: false,
                  })
                }
              >
                {tr(lang, "放弃草稿", "Discard draft")}
              </Button>
            )}
            <Button variant="ghost" type="button" className={cn("btn btn-ghost h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)]", TOP_ACT_BTN)} onClick={() => setEditing(null)}>
              {tr(lang, "取消", "Cancel")}
            </Button>
            <Button variant="default" type="button" className={cn("btn btn-primary h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto bg-primary text-primary-foreground shadow-[var(--shadow-sm)] hover:opacity-[0.88]", TOP_ACT_BTN)} disabled={saving} onClick={save}>
              {saveLabel}
            </Button>
          </div>
        </div>

        <div
          className="grid grid-cols-[minmax(0,1fr)_330px] items-start gap-[18px] max-lg:grid-cols-[minmax(0,1fr)_292px] max-md:block"
          data-pane={mobilePane}
        >
          <section
            className={cn(
              "min-w-0 rounded-2xl border border-border bg-card px-9 pt-[26px] pb-[30px] shadow-(--shadow-md) max-lg:px-[26px] max-lg:pt-[22px] max-lg:pb-[26px] max-md:rounded-[14px] max-md:px-[18px] max-md:pt-[18px] max-md:pb-[22px]",
              mobilePane === "preview" && "max-md:pb-[14px]",
            )}
            aria-label={tr(lang, "编辑模板", "Edit template")}
          >
            {editing.parsed.malformed && (
              <div className={cn(ERROR_BOX, mobilePane === "preview" && "max-md:hidden")} role="alert">
                {tr(
                  lang,
                  "这个模板的开头部分无法识别，下面按原文编辑，图标 / 标题格式 / 标签暂不可改。",
                  "This template's header could not be read, so it is edited as-is and icon / title format / tags are unavailable.",
                )}
              </div>
            )}
            {saveError && (
              <div className={cn(ERROR_BOX, mobilePane === "preview" && "max-md:hidden")} role="alert">
                {saveError}
              </div>
            )}
            <div
              className={cn(
                "mb-[14px] flex items-center gap-[9px]",
                mobilePane === "preview" && "max-md:mb-0",
              )}
            >
              <span className="flex items-center gap-[6px] text-[12.5px] font-[650] whitespace-nowrap text-muted-foreground">
                <LayoutTemplate className="size-3.5" />
                {tr(lang, "样张骨架", "Proof skeleton")}
              </span>
              <span className="truncate text-[12px] text-muted-foreground max-md:hidden">
                {tr(lang, "紫色是创建时才填的空 · 输入 {{ 插入变量", "Purple blanks fill at creation · type {{ to insert a variable")}
              </span>
              <span className="flex-1" />
              <Segmented
                className="hidden! flex-none max-md:inline-flex! [&_button]:min-h-7! [&_button]:px-[14px]! [&_button]:py-0.5! [&_button]:text-[13px]! [&_button]:font-[550]!"
                label={tr(lang, "骨架或生成", "Skeleton or generated")}
                value={mobilePane}
                onChange={setMobilePane}
                options={[
                  { value: "edit", label: tr(lang, "骨架", "Skeleton") },
                  { value: "preview", label: tr(lang, "生成", "Generated") },
                ]}
              />
            </div>

            {/* Mobile preview pane hides the sheet body; the head row
                (with the segment) stays so the user can switch back. */}
            <div className={cn("contents", mobilePane === "preview" && "max-md:hidden")}>
            <div className="relative">
              <pre ref={patternBackRef} className={cn(HL_BACK, PATTERN_TEXT, "whitespace-pre [word-break:normal]")} aria-hidden="true">
                {highlight(fields.titleFormat)}
              </pre>
              <input
                ref={patternRef}
                className={cn(HL_INPUT, PATTERN_TEXT, "min-h-[38px]")}
                value={fields.titleFormat}
                disabled={editing.parsed.malformed}
                placeholder={tr(lang, "标题格式，如 {{date}} 每日记录", "Title format, e.g. {{date}} Daily log")}
                aria-label={tr(lang, "标题格式", "Title format")}
                autoComplete="off"
                spellCheck={false}
                onFocus={() => {
                  lastFieldRef.current = "pattern";
                }}
                onScroll={(event) => {
                  if (patternBackRef.current) {
                    patternBackRef.current.scrollLeft = event.currentTarget.scrollLeft;
                  }
                }}
                onChange={(event) => {
                  patchFields({ titleFormat: event.target.value });
                  checkCompletion("pattern", event.target.value, event.target.selectionStart ?? 0);
                }}
                onKeyDown={completionKeyDown("pattern")}
                onBlur={() => window.setTimeout(() => setCompletion(null), 120)}
              />
              {completionBox("pattern")}
            </div>
            <p className="mx-0 mt-[7px] mb-0 flex flex-wrap items-center gap-[7px] text-[12.5px] text-muted-foreground">
              <span>{tr(lang, "今天生成", "Today it makes")}</span>
              <span className="font-semibold text-foreground">{generatedTitle}</span>
              <span className="mono text-[11.5px]">{generatedFile}</span>
            </p>

            <div className="mx-0 mt-4 mb-0 flex items-center gap-[10px] border-t border-b border-border px-0 py-[10px]">
              <span className="flex flex-none items-center gap-[6px] text-[13px] text-muted-foreground">
                <Tag className="size-3.5" />
                {tr(lang, "标签", "Tags")}
              </span>
              <span
                className="flex min-w-0 flex-1 cursor-text flex-wrap items-center gap-[5px]"
                onClick={(event) => {
                  if (event.target === event.currentTarget) {
                    event.currentTarget.querySelector("input")?.focus();
                  }
                }}
              >
                {fields.tags.map((tag) => (
                  <span key={tag} className="badge tag-badge inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-[3px] text-[11.5px] leading-none font-medium whitespace-nowrap text-secondary-foreground [&.green]:bg-[rgba(15,123,108,0.13)] [&.green]:text-[#0f7b6c] dark:[&.green]:text-[#4cc2ab] [&.amber]:bg-[rgba(245,158,11,0.15)] [&.amber]:text-[#b45309] dark:[&.amber]:text-[#fbbf24] border border-transparent px-[7px] py-0.5 hover:border-[color:var(--border-strong)] [&>span]:text-[10px] [&>span]:text-muted-foreground [&.tier-xl]:text-[13px] [&.tier-lg]:text-xs [&.tier-md]:text-[11.5px] [&.tier-sm]:text-[10.5px] [&.active]:bg-primary [&.active]:text-primary-foreground">
                    #{tag}
                    <button
                      type="button"
                      className="min-h-0 p-0.5 text-[11px] leading-none opacity-55 hover:opacity-100"
                      aria-label={tr(lang, `移除标签 ${tag}`, `Remove tag ${tag}`)}
                      onClick={() => patchFields({ tags: fields.tags.filter((item) => item !== tag) })}
                    >
                      ×
                    </button>
                  </span>
                ))}
                <input
                  className="min-h-[26px] min-w-[110px] flex-1 border-0 bg-transparent px-0.5 py-0 text-[13px] text-foreground outline-none placeholder:text-muted-foreground placeholder:opacity-75 max-md:text-[16px]"
                  value={tagInput}
                  disabled={editing.parsed.malformed}
                  aria-label={tr(lang, "添加标签", "Add a tag")}
                  placeholder={
                    fields.tags.length
                      ? tr(lang, "继续添加…", "Add more…")
                      : tr(lang, "输入标签，Enter 确认，如 日记", "Type a tag and press Enter, e.g. journal")
                  }
                  autoComplete="off"
                  onChange={(event) => setTagInput(event.target.value)}
                  onBlur={() => commitTags(tagInput)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === "," || event.key === "，") {
                      event.preventDefault();
                      commitTags(tagInput);
                    } else if (event.key === "Backspace" && !tagInput && fields.tags.length) {
                      patchFields({ tags: fields.tags.slice(0, -1) });
                    }
                  }}
                />
              </span>
            </div>

            <div className="relative mt-4">
              <pre ref={bodyBackRef} className={cn(HL_BACK, BODY_TEXT)} aria-hidden="true">
                {highlight(fields.body)}
                {"\n"}
              </pre>
              <textarea
                ref={bodyRef}
                className={cn(HL_INPUT, BODY_TEXT, "h-[360px] min-h-[360px] max-md:h-[300px] max-md:min-h-[300px]")}
                value={fields.body}
                aria-label={tr(lang, "正文骨架", "Body skeleton")}
                placeholder={tr(
                  lang,
                  "用 Markdown 写正文骨架，## 是二级标题，- [ ] 是待办。输入 {{ 留一个创建时才填的空。",
                  "Write the skeleton in Markdown — ## is a heading, - [ ] is a to-do. Type {{ to leave a blank for creation day.",
                )}
                spellCheck={false}
                onFocus={() => {
                  lastFieldRef.current = "body";
                }}
                onScroll={(event) => {
                  if (bodyBackRef.current) {
                    bodyBackRef.current.scrollTop = event.currentTarget.scrollTop;
                    bodyBackRef.current.scrollLeft = event.currentTarget.scrollLeft;
                  }
                }}
                onChange={(event) => {
                  patchFields({ body: event.target.value });
                  checkCompletion("body", event.target.value, event.target.selectionStart);
                }}
                onKeyDown={completionKeyDown("body")}
                onBlur={() => window.setTimeout(() => setCompletion(null), 120)}
              />
              {completionBox("body")}
            </div>
            </div>
          </section>

          <aside className="sticky top-[14px] flex min-w-0 flex-col gap-[14px] max-md:static max-md:mt-[14px]">
            <section
              className={cn(RAIL_CARD, mobilePane === "edit" && "max-md:hidden")}
              aria-label={tr(lang, "生成的笔记预览", "Generated note preview")}
            >
              <div className={RAIL_HEAD}>
                <span className={RAIL_HEAD_TITLE}>
                  <Eye className="size-3.5" />
                  {tr(lang, "今天生成", "Generated today")}
                </span>
                <span className={RAIL_HEAD_HINT}>{tr(lang, "变量已按现在替换", "Variables resolved as of now")}</span>
              </div>
              <div className="max-h-[calc(100dvh-330px)] min-h-[180px] overflow-y-auto [scrollbar-width:thin] max-md:max-h-none max-md:overflow-visible">
                <div className="tpl-preview px-[22px]! pt-5! pb-3!">
                  <div className="tpl-pv-icon" aria-hidden="true">
                    {fields.icon || "📝"}
                  </div>
                  <p className="tpl-pv-title text-[23px]!">{generatedTitle}</p>
                  <div className="tpl-pv-props">
                    {fields.tags.length > 0 && (
                      <div className="tpl-pv-prop">
                        <span className="k">
                          <Tag className="size-3.5" />
                          {tr(lang, "标签", "Tags")}
                        </span>
                        <span className="v">
                          {fields.tags.map((tag) => (
                            <span key={tag} className="badge tag-badge inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-[3px] text-[11.5px] leading-none font-medium whitespace-nowrap text-secondary-foreground [&.green]:bg-[rgba(15,123,108,0.13)] [&.green]:text-[#0f7b6c] dark:[&.green]:text-[#4cc2ab] [&.amber]:bg-[rgba(245,158,11,0.15)] [&.amber]:text-[#b45309] dark:[&.amber]:text-[#fbbf24] border border-transparent px-[7px] py-0.5 hover:border-[color:var(--border-strong)] [&>span]:text-[10px] [&>span]:text-muted-foreground [&.tier-xl]:text-[13px] [&.tier-lg]:text-xs [&.tier-md]:text-[11.5px] [&.tier-sm]:text-[10.5px] [&.active]:bg-primary [&.active]:text-primary-foreground">
                              #{tag}
                            </span>
                          ))}
                        </span>
                      </div>
                    )}
                    <div className="tpl-pv-prop">
                      <span className="k">
                        <FileText className="size-3.5" />
                        {tr(lang, "源文件", "File")}
                      </span>
                      <span className="v mono">{generatedFile}</span>
                    </div>
                  </div>
                  <div className="tpl-pv-body text-[15px] leading-[1.72] [&_blockquote]:mx-0 [&_blockquote]:mt-0 [&_blockquote]:mb-[6px] [&_blockquote]:border-l-[3px] [&_blockquote]:border-l-[color:var(--border-strong)] [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground [&_code]:rounded [&_code]:bg-secondary [&_code]:px-[5px] [&_code]:py-px [&_code]:font-[family-name:var(--mono-font-family)] [&_code]:text-[0.9em] [&_h1]:mx-0 [&_h1]:mt-[14px] [&_h1]:mb-0.5 [&_h1]:text-[23px] [&_h2]:mx-0 [&_h2]:mt-[18px] [&_h2]:mb-0.5 [&_h2]:text-[20px] [&_h3]:mx-0 [&_h3]:mt-[14px] [&_h3]:mb-0.5 [&_h3]:text-[17px] [&_input[type=checkbox]]:mt-0 [&_input[type=checkbox]]:mr-2 [&_input[type=checkbox]]:mb-0 [&_input[type=checkbox]]:ml-0 [&_input[type=checkbox]]:size-[19px] [&_input[type=checkbox]]:appearance-none [&_input[type=checkbox]]:rounded-[5px] [&_input[type=checkbox]]:border-[1.6px] [&_input[type=checkbox]]:border-[color:var(--border-strong)] [&_input[type=checkbox]]:bg-card [&_input[type=checkbox]]:align-[-3px] [&_input[type=checkbox]:checked]:border-[color:var(--link)] [&_input[type=checkbox]:checked]:bg-[var(--link)] [&_li:has(>input[type=checkbox])]:ml-[-1.35em] [&_li:has(>input[type=checkbox])]:list-none [&_ol]:mb-[6px] [&_ol]:pl-[1.35em] [&_ol]:text-[15px] [&_ol]:leading-[1.72] [&_p]:mb-[6px]! [&_p]:text-[15px] [&_p]:leading-[1.72] [&_ul]:mb-[6px] [&_ul]:pl-[1.35em] [&_ul]:text-[15px] [&_ul]:leading-[1.72]">
                    {preview.split(TEMPLATE_CURSOR_MARK).map((segment, index, segments) => (
                      <Fragment key={index}>
                        {segment.split(TEMPLATE_CLIPBOARD_MARK).map((part, partIndex, parts) => (
                          <Fragment key={partIndex}>
                            <ReactMarkdown remarkPlugins={[remarkGfm]}>{part}</ReactMarkdown>
                            {partIndex < parts.length - 1 && (
                              <span className="inline-flex items-center gap-[5px] rounded-full border border-dashed border-[color:var(--border-strong)] bg-secondary px-2 py-px align-[-2px] text-[0.86em] font-[550] whitespace-nowrap text-muted-foreground">
                                <Clipboard className="size-3" />
                                {tr(lang, "剪贴板内容", "Clipboard")}
                              </span>
                            )}
                          </Fragment>
                        ))}
                        {index < segments.length - 1 && (
                          <span
                            className="tpl-caret"
                            role="img"
                            aria-label={tr(lang, "光标落点", "Cursor position")}
                            title={tr(lang, "创建后光标停在这里", "Cursor lands here after creation")}
                          />
                        )}
                      </Fragment>
                    ))}
                  </div>
                </div>
              </div>
            </section>

            <section className={RAIL_CARD} aria-label={tr(lang, "本模板用到的变量", "Variables used in this template")}>
              <div className={RAIL_HEAD}>
                <span className={RAIL_HEAD_TITLE}>
                  <Braces className="size-3.5" />
                  {tr(lang, "留的空", "Blanks left")}
                </span>
                <span className={RAIL_HEAD_HINT}>{tr(lang, "创建时逐个填上", "Filled in at creation")}</span>
              </div>
              <div className="px-[15px] pt-2 pb-3">
                {usedVars.length === 0 ? (
                  <p className="m-0 px-0 py-1 text-[12.5px] leading-[1.65] text-muted-foreground">
                    {tr(
                      lang,
                      "还没有留空。输入 {{date}} 这类变量，创建那天会自动填上。",
                      "No blanks yet. Type a variable like {{date}} and creation day fills it in.",
                    )}
                  </p>
                ) : (
                  usedVars.map((code) => {
                    const known = isKnownTemplateVar(code);
                    return (
                      <div key={code} className="flex items-baseline gap-[9px] border-b border-dashed border-border px-0 py-[5px] text-[12.5px] last:border-b-0">
                        <span className={cn(VAR_CHIP, !known && VAR_CHIP_UNKNOWN)}>{code}</span>
                        <span className="mono ml-auto max-w-[52%] truncate text-[11.5px] text-muted-foreground">
                          {known ? varExample(code) : tr(lang, "未知变量，不会替换", "Unknown variable — not substituted")}
                        </span>
                      </div>
                    );
                  })
                )}
              </div>
            </section>

            <section
              className={cn(RAIL_CARD, mobilePane === "preview" && "max-md:hidden")}
              aria-label={tr(lang, "插入变量", "Insert variable")}
            >
              <div className={RAIL_HEAD}>
                <span className={RAIL_HEAD_TITLE}>
                  <Plus className="size-3.5" />
                  {tr(lang, "插入变量", "Insert variable")}
                </span>
                <span className={RAIL_HEAD_HINT}>
                  {tr(lang, "点按插入光标处，或在正文输入 {{", "Click to insert at the cursor, or type {{ in the body")}
                </span>
              </div>
              <div className="px-3 pt-[10px] pb-3">
                {TEMPLATE_VAR_GROUPS.map((group) => (
                  <div key={group.en} className="mt-[9px] first:mt-0">
                    <h4 className="mx-0.5 mt-0 mb-[6px] text-[11px] font-[650] tracking-[0.04em] text-muted-foreground">{tr(lang, group.zh, group.en)}</h4>
                    <div className="flex flex-wrap gap-[5px]">
                      {group.vars.map(([code, zh, en]) => (
                        <button
                          key={code}
                          type="button"
                          className={cn(
                            "mono min-h-7 cursor-pointer rounded-full border border-border bg-muted px-[9px] py-[3px] text-[11.5px] font-semibold text-foreground transition-[background_0.13s,border-color_0.13s,scale_0.1s] hover:border-[color:rgba(124,92,255,0.4)] hover:bg-[rgba(124,92,255,0.12)] active:scale-95 max-md:min-h-9 max-md:px-3 max-md:py-[5px] max-md:text-[12.5px]",
                            insertedVar === code &&
                              "border-[color:rgba(124,92,255,0.55)] bg-[rgba(124,92,255,0.2)]",
                          )}
                          title={`${tr(lang, zh, en)} · ${code}`}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => insertVariable(code)}
                        >
                          {code}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
              <div className="border-t border-border px-[15px] py-[9px] text-[11.5px] leading-[1.65] text-muted-foreground [&_code]:rounded [&_code]:bg-secondary [&_code]:px-[5px] [&_code]:py-px [&_code]:font-[family-name:var(--mono-font-family)] [&_code]:text-[11px]">
                {tr(lang, "格式 ", "Format ")}
                <code>{"{{date:YYYY-MM-DD}}"}</code>
                {tr(lang, "（YYYY MM DD HH mm ss dddd ww）· 偏移 ", " (YYYY MM DD HH mm ss dddd ww) · Offset ")}
                <code>{"{{date:+1d}}"}</code> <code>{"{{date:-1w}}"}</code> <code>{"{{time:+2h}}"}</code>
                {tr(lang, "，可组合 ", ", combinable ")}
                <code>{"{{date:+1d:YYYY-MM-DD}}"}</code>
                {tr(
                  lang,
                  "。变量只做替换，不做条件、循环与脚本；未知变量原样保留并标红。",
                  ". Variables only substitute — no conditions, loops or scripts; unknown variables stay as written and are marked red.",
                )}
              </div>
            </section>
          </aside>
        </div>

        <div className="hidden max-md:sticky max-md:bottom-[10px] max-md:z-20 max-md:mt-[14px] max-md:flex max-md:gap-[10px] max-md:rounded-[14px] max-md:border max-md:border-[color:var(--border-strong)] max-md:bg-[color-mix(in_srgb,var(--card)_92%,transparent)] max-md:p-[10px] max-md:shadow-(--shadow-md) max-md:backdrop-blur-[10px]">
          <Button variant="outline" type="button" className={cn("btn btn-outline h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent", "h-[46px]! flex-1 text-[15px]!")} onClick={() => setEditing(null)}>
            {tr(lang, "取消", "Cancel")}
          </Button>
          <Button variant="default" type="button" className={cn("btn btn-primary h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto bg-primary text-primary-foreground shadow-[var(--shadow-sm)] hover:opacity-[0.88]", "h-[46px]! flex-1 text-[15px]!")} disabled={saving} onClick={save}>
            {saveLabel}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="utility wide px-7! pt-[42px]! pb-[72px]! max-md:pr-[max(16px,env(safe-area-inset-right,0px))]! max-md:pb-[60px]! max-md:pl-[max(16px,env(safe-area-inset-left,0px))]! max-md:pt-[22px]!">
      <h1 className="mx-0 mt-0 mb-[7px] text-[31px] font-[720] tracking-[-0.015em] max-md:text-[24px]">{tr(lang, "模板管理", "Templates")}</h1>
      <div className="mb-[18px] flex flex-wrap items-end gap-4 max-md:items-stretch">
        <p className="m-0 max-w-[560px] flex-[1_1_380px] text-[15px] leading-[1.65] text-muted-foreground">
          {tr(
            lang,
            "每张卡片就是今天用它新建会得到的笔记，紫色芯片是创建时才填的空。点卡片改骨架，点「用此新建」直接开始；空白笔记始终是默认。",
            "Each card is the note you would get creating from it today — purple chips are blanks filled at creation time. Click a card to edit its skeleton, or start right away; blank is always the default.",
          )}
        </p>
        <span className="flex-1" />
        <label className="flex h-auto min-w-[min(300px,100%)] items-center gap-2 rounded-[10px] border border-border bg-card px-3 text-muted-foreground shadow-(--shadow-sm) focus-within:border-[color:var(--link)] focus-within:shadow-[0_0_0_3px_var(--ring)] max-md:flex-[1_1_100%]">
          <Search className="size-4" />
          <input
            className="min-h-10 min-w-0 flex-1 border-0 bg-transparent text-[14px] text-foreground outline-none max-md:min-h-[42px] max-md:text-[16px]"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={tr(lang, "按名称、说明或标签搜索…", "Search by name, description or tag…")}
            aria-label={tr(lang, "搜索模板", "Search templates")}
          />
        </label>
      </div>

      {showSkeleton && <TemplatesSkeleton />}

      {!loading && templates.length === 0 && (
        <div className={cn(emptyStateClass, "tpl-empty")}>
          <div className="e-ic mb-[9px] text-[34px]" aria-hidden="true">
            🗂️
          </div>
          <h3>{tr(lang, "还没有模板", "No templates yet")}</h3>
          <p>
            {tr(
              lang,
              "新建第一个模板，或在笔记更多菜单里把现有笔记存为模板。新建笔记时仍可创建空白笔记。",
              "Create your first template, or save an existing note as one from its menu. Blank notes are always available.",
            )}
          </p>
          <p className="tpl-empty-acts mt-[14px]!">
            <Button variant="default" type="button" className="btn btn-primary h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto bg-primary text-primary-foreground shadow-[var(--shadow-sm)] hover:opacity-[0.88]" onClick={openNew}>
              {tr(lang, "新建模板", "New template")}
            </Button>
          </p>
        </div>
      )}

      {!loading && templates.length > 0 && visibleTemplates.length === 0 && (
        <div className={cn(emptyStateClass, "tpl-empty")}>
          <div className="e-ic mb-[9px] text-[34px]" aria-hidden="true">
            🗂️
          </div>
          <h3>{tr(lang, "没有符合条件的模板", "No templates match")}</h3>
          <p>{tr(lang, "换个关键词，或清除搜索试试。", "Try another keyword, or clear the search.")}</p>
          <p className="tpl-empty-acts mt-[14px]!">
            <Button variant="outline" type="button" className="btn btn-outline h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent" onClick={() => setQuery("")}>
              {tr(lang, "清除搜索", "Clear search")}
            </Button>
          </p>
        </div>
      )}

      {visibleTemplates.length > 0 && (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(312px,1fr))] items-stretch gap-[14px] max-md:grid-cols-1">
          {!query.trim() && (
            <button
              type="button"
              className="flex min-h-[262px] cursor-pointer animate-[act-in_0.5s_var(--ease-out)_backwards] flex-col items-center justify-center gap-[7px] rounded-[14px] border-[1.5px] border-dashed border-[color:var(--border-strong)] bg-transparent p-[22px] text-center text-muted-foreground transition-[border-color_0.16s,color_0.16s,background_0.16s] [font:inherit] hover:border-[color:var(--brand1)] hover:bg-[color-mix(in_srgb,var(--brand1)_5%,transparent)] hover:text-foreground motion-reduce:animate-none max-md:min-h-[150px]"
              onClick={openNew}
            >
              <span className="grid size-11 place-items-center rounded-full bg-secondary text-foreground">
                <Plus className="size-5" />
              </span>
              <strong className="text-[15px] text-foreground">{tr(lang, "新建模板", "New template")}</strong>
              <span className="max-w-[230px] text-[12.5px] leading-[1.6]">
                {tr(
                  lang,
                  "从一张空白样张开始，写下骨架，把创建时才知道的部分留成变量。",
                  "Start from a blank proof sheet: write the skeleton, leave what only creation day knows as variables.",
                )}
              </span>
            </button>
          )}
          {visibleTemplates.map((tpl, index) => (
            <TemplateCard
              key={tpl.name}
              delayMs={Math.min(index + (query.trim() ? 0 : 1), 8) * 45}
              tpl={tpl}
              body={bodies[tpl.name]}
              onEdit={() => openEdit(tpl)}
              onUse={() => setPickerPreset(tpl.name)}
              onDuplicate={() => duplicate(tpl)}
              onDelete={() => remove(tpl)}
            />
          ))}
        </div>
      )}

      <NewNoteModal
        open={pickerPreset !== null}
        folder=""
        templates={templates}
        presetTemplate={pickerPreset ?? undefined}
        busy={creating}
        onClose={() => setPickerPreset(null)}
        onCreate={(template, title, clipboard) => {
          setCreating(true);
          void apiClient
            .createNote({
              title,
              template: template || undefined,
              clipboard,
            })
            .then((created) => {
              setPickerPreset(null);
              void vault.invalidateData();
              onOpenNote(created.path);
              onToast(
                template
                  ? tr(lang, `已用模板「${template}」新建：${created.path}`, `Created from template “${template}”: ${created.path}`)
                  : tr(lang, `已新建笔记：${created.path}`, `Created note: ${created.path}`),
                "success",
              );
            })
            .catch((err) => onToast(errorMessage(err, "Create failed"), "error"))
            .finally(() => setCreating(false));
        }}
      />
    </div>
  );
}

function TemplateCard({
  tpl,
  body,
  delayMs,
  onEdit,
  onUse,
  onDuplicate,
  onDelete,
}: {
  tpl: TemplateInfo;
  body: string | undefined;
  delayMs: number;
  onEdit: () => void;
  onUse: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const { lang, prefs } = usePreferences();
  const [deleteArmed, setDeleteArmed] = useState(false);
  const generatedTitle =
    resolveTemplateVars(tpl.title_format ?? "", lang, tpl.name)
      .split(TEMPLATE_CURSOR_MARK)
      .join("")
      .trim() || tpl.name;
  return (
    <article
      className="flex w-full cursor-pointer animate-[act-in_0.5s_var(--ease-out)_backwards] flex-col overflow-hidden rounded-[14px] border border-border bg-card text-left shadow-(--shadow-sm) transition-[border-color_0.16s,translate_0.16s_var(--ease-out),box-shadow_0.16s] hover:-translate-y-0.5 hover:border-[color:var(--border-strong)] hover:shadow-(--shadow-md) focus-visible:outline-2 focus-visible:outline-[color:var(--ring)] focus-visible:outline-offset-2 motion-reduce:animate-none motion-reduce:hover:translate-y-0"
      style={{ animationDelay: `${delayMs}ms` }}
      tabIndex={0}
      role="button"
      aria-label={tr(lang, `编辑模板 ${tpl.name}`, `Edit template ${tpl.name}`)}
      onClick={onEdit}
      onKeyDown={(event) => {
        if (event.key === "Enter" && event.target === event.currentTarget) {
          event.preventDefault();
          onEdit();
        }
      }}
    >
      <div className="flex items-start gap-[11px] px-4 pt-[15px] pb-[11px]">
        <span className="grid size-[38px] flex-none place-items-center rounded-[10px] bg-secondary text-[19px]" aria-hidden="true">
          {tpl.icon || "📝"}
        </span>
        <span className="min-w-0 flex-1">
          <h3 className="m-0 truncate text-[15.5px] leading-[1.3]">{tpl.name}</h3>
          {tpl.description && (
            <p className="mx-0 mt-0.5 mb-0 line-clamp-1 text-[12.5px] leading-[1.5] text-muted-foreground">
              {tpl.description}
            </p>
          )}
        </span>
        <DropdownMenu
          onOpenChange={(open) => {
            if (!open) setDeleteArmed(false);
          }}
        >
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon"
              type="button"
              className="icon-btn tpl-sc-more size-[30px] shrink-0 rounded-md text-muted-foreground transition-[background-color,color] duration-150 hover:bg-[var(--sidebar-hover)] hover:text-foreground disabled:opacity-40 [&.on]:text-[var(--brand3)] [&_svg:not([class*='size-'])]:size-auto -mt-1 -mr-1.5 mb-0 ml-0 flex-none"
              aria-label={tr(lang, "更多操作", "More actions")}
              title={tr(lang, "更多操作", "More actions")}
              onClick={(event) => event.stopPropagation()}
            >
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-[220px]" onClick={(event) => event.stopPropagation()}>
            <DropdownMenuLabel className="truncate">{tpl.name}</DropdownMenuLabel>
            <DropdownMenuItem onSelect={onDuplicate}>
              <Copy />
              {tr(lang, "复制模板", "Duplicate template")}
            </DropdownMenuItem>
            <DropdownMenuItem
              variant="destructive"
              onSelect={(event) => {
                if (!deleteArmed) {
                  // Two-stage confirm, completed inside the menu.
                  event.preventDefault();
                  setDeleteArmed(true);
                  return;
                }
                onDelete();
              }}
            >
              <Trash2 />
              {deleteArmed
                ? tr(lang, "确认删除？已创建的笔记不受影响", "Delete? Notes already created are unaffected")
                : tr(lang, "删除模板", "Delete template")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className="relative mx-3 my-0 min-h-[158px] flex-1 overflow-hidden rounded-[10px] border border-border bg-muted px-4 pt-[14px] pb-[10px] after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:h-[34px] after:bg-[linear-gradient(transparent,var(--muted))] after:content-['']">
        <p className="mx-0 mt-0 mb-[7px] font-[family-name:var(--editor-font-family)] text-[17px] leading-[1.35] font-[720] tracking-[-0.01em] [word-break:break-word]">{generatedTitle}</p>
        {tpl.tags.length > 0 && (
          <div className="mb-[9px] flex flex-wrap gap-[5px]">
            {tpl.tags.map((tag) => (
              <span key={tag} className="badge tag-badge inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-[3px] text-[11.5px] leading-none font-medium whitespace-nowrap text-secondary-foreground [&.green]:bg-[rgba(15,123,108,0.13)] [&.green]:text-[#0f7b6c] dark:[&.green]:text-[#4cc2ab] [&.amber]:bg-[rgba(245,158,11,0.15)] [&.amber]:text-[#b45309] dark:[&.amber]:text-[#fbbf24] border border-transparent px-[7px] py-0.5 hover:border-[color:var(--border-strong)] [&>span]:text-[10px] [&>span]:text-muted-foreground [&.tier-xl]:text-[13px] [&.tier-lg]:text-xs [&.tier-md]:text-[11.5px] [&.tier-sm]:text-[10.5px] [&.active]:bg-primary [&.active]:text-primary-foreground">
                #{tag}
              </span>
            ))}
          </div>
        )}
        {body !== undefined ? (
          <TemplateSkeletonLines body={body} />
        ) : (
          <DelayedSkeleton>
            <SampleLinesSkeleton />
          </DelayedSkeleton>
        )}
      </div>
      <div className="flex items-center gap-2 px-4 pt-3 pb-[14px]">
        <span className="min-w-0 flex-1 truncate text-[12px] text-muted-foreground tabular-nums">
          {tr(lang, `使用 ${tpl.use_count} 次`, `Used ${tpl.use_count} times`)}
          {tpl.updated_at &&
            tr(
              lang,
              ` · 更新于 ${formatDisplay(tpl.updated_at, prefs)}`,
              ` · Updated ${formatDisplay(tpl.updated_at, prefs)}`,
            )}
        </span>
        <Button variant="ghost"
          type="button"
          className={cn("btn btn-ghost h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)]", FOOT_BTN)}
          onClick={(event) => {
            event.stopPropagation();
            onEdit();
          }}
        >
          {tr(lang, "编辑", "Edit")}
        </Button>
        <Button variant="default"
          type="button"
          className={cn("btn btn-primary h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto bg-primary text-primary-foreground shadow-[var(--shadow-sm)] hover:opacity-[0.88]", FOOT_BTN)}
          onClick={(event) => {
            event.stopPropagation();
            onUse();
          }}
        >
          <PenLine className="size-3.5" />
          {tr(lang, "用此新建", "Use template")}
        </Button>
      </div>
    </article>
  );
}
