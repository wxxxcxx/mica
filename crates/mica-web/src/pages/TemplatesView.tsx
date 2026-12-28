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
          <span key={index} className={cn("tpl-var-chip mono", !isKnownTemplateVar(part) && "unknown")}>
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
    return <div className="tpl-proof-empty">{tr(lang, "正文骨架是空的", "The body skeleton is empty")}</div>;
  }
  return (
    <div className="tpl-proof-lines">
      {lines.map((line, index) => {
        const text = line.trim();
        const heading = text.match(/^#{1,3}\s+(.*)$/);
        if (heading) {
          return (
            <div key={index} className="pl pl-h">
              <VarChips text={heading[1]} />
            </div>
          );
        }
        const task = text.match(/^- \[[ xX]\]\s?(.*)$/);
        if (task) {
          return (
            <div key={index} className="pl">
              <span className="pl-box" aria-hidden="true" />
              <VarChips text={task[1]} />
            </div>
          );
        }
        if (text.startsWith("- ")) {
          return (
            <div key={index} className="pl">
              · <VarChips text={text.slice(2)} />
            </div>
          );
        }
        if (text.startsWith("> ")) {
          return (
            <div key={index} className="pl pl-q">
              <VarChips text={text.slice(2)} />
            </div>
          );
        }
        return (
          <div key={index} className="pl">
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
        <div className="tple-complete" style={top ? { top } : undefined} role="listbox" aria-label={tr(lang, "插入变量", "Insert variable")}>
          {completionOptions.map(([code, zh, en], index) => (
            <button
              key={code}
              type="button"
              role="option"
              aria-selected={index === completion.sel}
              className={cn("pop-item", index === completion.sel && "sel")}
              onMouseDown={(event) => {
                event.preventDefault();
                const element = fieldElement(field);
                insertAt(field, completion.from, element?.selectionStart ?? completion.from, code);
              }}
            >
              <code>{code}</code>
              <span className="c-d">{tr(lang, zh, en)}</span>
              <span className="c-eg">{varExample(code)}</span>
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
            <span key={index} className={cn("v", !isKnownTemplateVar(part) && "unknown")}>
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
        className="tple-page"
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
            event.preventDefault();
            save();
          }
        }}
      >
        <div className="tple-top">
          <Button variant="outline" type="button" className="btn btn-outline tple-back h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent" onClick={() => setEditing(null)}>
            <ChevronLeft className="size-3.5" />
            {tr(lang, "模板管理", "Templates")}
          </Button>
          <div className="tple-id">
            <div className="tpl-icon-field">
              <button
                type="button"
                className="tple-icon"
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
            <div className="tple-id-fields">
              <input
                ref={nameRef}
                className="tple-name"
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
                className="tple-desc"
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
            <span className="tple-meta">{tr(lang, "已恢复上次未保存的草稿", "Restored your unsaved draft")}</span>
          ) : (
            existingInfo && (
              <span className="tple-meta">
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
          <div className="tple-top-acts">
            {dirty && (
              <Button variant="ghost"
                type="button"
                className="btn btn-ghost h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)]"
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
            <Button variant="ghost" type="button" className="btn btn-ghost h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)]" onClick={() => setEditing(null)}>
              {tr(lang, "取消", "Cancel")}
            </Button>
            <Button variant="default" type="button" className="btn btn-primary h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto bg-primary text-primary-foreground shadow-[var(--shadow-sm)] hover:opacity-[0.88]" disabled={saving} onClick={save}>
              {saveLabel}
            </Button>
          </div>
        </div>

        <div className="tple" data-pane={mobilePane}>
          <section className="tple-sheet" aria-label={tr(lang, "编辑模板", "Edit template")}>
            {editing.parsed.malformed && (
              <div className="tpl-error show" role="alert">
                {tr(
                  lang,
                  "这个模板的开头部分无法识别，下面按原文编辑，图标 / 标题格式 / 标签暂不可改。",
                  "This template's header could not be read, so it is edited as-is and icon / title format / tags are unavailable.",
                )}
              </div>
            )}
            {saveError && (
              <div className="tpl-error show" role="alert">
                {saveError}
              </div>
            )}
            <div className="tple-sheet-head">
              <span className="sh-t">
                <LayoutTemplate className="size-3.5" />
                {tr(lang, "样张骨架", "Proof skeleton")}
              </span>
              <span className="sh-hint">
                {tr(lang, "紫色是创建时才填的空 · 输入 {{ 插入变量", "Purple blanks fill at creation · type {{ to insert a variable")}
              </span>
              <span className="sp" />
              <Segmented
                className="tple-pane-seg"
                label={tr(lang, "骨架或生成", "Skeleton or generated")}
                value={mobilePane}
                onChange={setMobilePane}
                options={[
                  { value: "edit", label: tr(lang, "骨架", "Skeleton") },
                  { value: "preview", label: tr(lang, "生成", "Generated") },
                ]}
              />
            </div>

            <div className="hl-wrap tple-pattern-wrap">
              <pre ref={patternBackRef} className="hl-back" aria-hidden="true">
                {highlight(fields.titleFormat)}
              </pre>
              <input
                ref={patternRef}
                className="hl-input"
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
            <p className="tple-generated">
              <span>{tr(lang, "今天生成", "Today it makes")}</span>
              <span className="g-title">{generatedTitle}</span>
              <span className="g-file">{generatedFile}</span>
            </p>

            <div className="tple-tags-row">
              <span className="k">
                <Tag className="size-3.5" />
                {tr(lang, "标签", "Tags")}
              </span>
              <span
                className="tple-tags"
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
                      className="tag-x"
                      aria-label={tr(lang, `移除标签 ${tag}`, `Remove tag ${tag}`)}
                      onClick={() => patchFields({ tags: fields.tags.filter((item) => item !== tag) })}
                    >
                      ×
                    </button>
                  </span>
                ))}
                <input
                  className="tple-tag-input"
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

            <div className="hl-wrap tple-body-wrap">
              <pre ref={bodyBackRef} className="hl-back" aria-hidden="true">
                {highlight(fields.body)}
                {"\n"}
              </pre>
              <textarea
                ref={bodyRef}
                className="hl-input"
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
          </section>

          <aside className="tple-rail">
            <section className="tple-rail-card tple-proof-card" aria-label={tr(lang, "生成的笔记预览", "Generated note preview")}>
              <div className="tple-rail-head">
                <span className="rh-t">
                  <Eye className="size-3.5" />
                  {tr(lang, "今天生成", "Generated today")}
                </span>
                <span className="rh-hint">{tr(lang, "变量已按现在替换", "Variables resolved as of now")}</span>
              </div>
              <div className="tple-proof-scroll">
                <div className="tpl-preview">
                  <div className="tpl-pv-icon" aria-hidden="true">
                    {fields.icon || "📝"}
                  </div>
                  <p className="tpl-pv-title">{generatedTitle}</p>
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
                  <div className="tpl-pv-body tple-pv-body">
                    {preview.split(TEMPLATE_CURSOR_MARK).map((segment, index, segments) => (
                      <Fragment key={index}>
                        {segment.split(TEMPLATE_CLIPBOARD_MARK).map((part, partIndex, parts) => (
                          <Fragment key={partIndex}>
                            <ReactMarkdown remarkPlugins={[remarkGfm]}>{part}</ReactMarkdown>
                            {partIndex < parts.length - 1 && (
                              <span className="tpl-clip-ph">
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

            <section className="tple-rail-card" aria-label={tr(lang, "本模板用到的变量", "Variables used in this template")}>
              <div className="tple-rail-head">
                <span className="rh-t">
                  <Braces className="size-3.5" />
                  {tr(lang, "留的空", "Blanks left")}
                </span>
                <span className="rh-hint">{tr(lang, "创建时逐个填上", "Filled in at creation")}</span>
              </div>
              <div className="tple-used">
                {usedVars.length === 0 ? (
                  <p className="tple-used-empty">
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
                      <div key={code} className="tple-used-row">
                        <span className={cn("tpl-var-chip mono", !known && "unknown")}>{code}</span>
                        <span className="u-val">
                          {known ? varExample(code) : tr(lang, "未知变量，不会替换", "Unknown variable — not substituted")}
                        </span>
                      </div>
                    );
                  })
                )}
              </div>
            </section>

            <section className="tple-rail-card tple-palette-card" aria-label={tr(lang, "插入变量", "Insert variable")}>
              <div className="tple-rail-head">
                <span className="rh-t">
                  <Plus className="size-3.5" />
                  {tr(lang, "插入变量", "Insert variable")}
                </span>
                <span className="rh-hint">
                  {tr(lang, "点按插入光标处，或在正文输入 {{", "Click to insert at the cursor, or type {{ in the body")}
                </span>
              </div>
              <div className="tple-palette">
                {TEMPLATE_VAR_GROUPS.map((group) => (
                  <div key={group.en} className="tple-pal-group">
                    <h4>{tr(lang, group.zh, group.en)}</h4>
                    <div className="tple-pal-chips">
                      {group.vars.map(([code, zh, en]) => (
                        <button
                          key={code}
                          type="button"
                          className={cn("tple-pal-chip", insertedVar === code && "inserted")}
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
              <div className="tple-pal-foot">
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

        <div className="tple-foot">
          <Button variant="outline" type="button" className="btn btn-outline h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent" onClick={() => setEditing(null)}>
            {tr(lang, "取消", "Cancel")}
          </Button>
          <Button variant="default" type="button" className="btn btn-primary h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto bg-primary text-primary-foreground shadow-[var(--shadow-sm)] hover:opacity-[0.88]" disabled={saving} onClick={save}>
            {saveLabel}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="utility wide tpl-page">
      <h1>{tr(lang, "模板管理", "Templates")}</h1>
      <div className="tpl-head-row">
        <p className="lead">
          {tr(
            lang,
            "每张卡片就是今天用它新建会得到的笔记，紫色芯片是创建时才填的空。点卡片改骨架，点「用此新建」直接开始；空白笔记始终是默认。",
            "Each card is the note you would get creating from it today — purple chips are blanks filled at creation time. Click a card to edit its skeleton, or start right away; blank is always the default.",
          )}
        </p>
        <span className="sp" />
        <label className="tpl-search">
          <Search className="size-4" />
          <input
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
          <div className="e-ic" aria-hidden="true">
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
          <p className="tpl-empty-acts">
            <Button variant="default" type="button" className="btn btn-primary h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto bg-primary text-primary-foreground shadow-[var(--shadow-sm)] hover:opacity-[0.88]" onClick={openNew}>
              {tr(lang, "新建模板", "New template")}
            </Button>
          </p>
        </div>
      )}

      {!loading && templates.length > 0 && visibleTemplates.length === 0 && (
        <div className={cn(emptyStateClass, "tpl-empty")}>
          <div className="e-ic" aria-hidden="true">
            🗂️
          </div>
          <h3>{tr(lang, "没有符合条件的模板", "No templates match")}</h3>
          <p>{tr(lang, "换个关键词，或清除搜索试试。", "Try another keyword, or clear the search.")}</p>
          <p className="tpl-empty-acts">
            <Button variant="outline" type="button" className="btn btn-outline h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent" onClick={() => setQuery("")}>
              {tr(lang, "清除搜索", "Clear search")}
            </Button>
          </p>
        </div>
      )}

      {visibleTemplates.length > 0 && (
        <div className="tpl-grid">
          {!query.trim() && (
            <button type="button" className="tpl-new-card" onClick={openNew}>
              <span className="nc-ic">
                <Plus className="size-5" />
              </span>
              <strong>{tr(lang, "新建模板", "New template")}</strong>
              <span>
                {tr(
                  lang,
                  "从一张空白样张开始，写下骨架，把创建时才知道的部分留成变量。",
                  "Start from a blank proof sheet: write the skeleton, leave what only creation day knows as variables.",
                )}
              </span>
            </button>
          )}
          {visibleTemplates.map((tpl) => (
            <TemplateCard
              key={tpl.name}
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
  onEdit,
  onUse,
  onDuplicate,
  onDelete,
}: {
  tpl: TemplateInfo;
  body: string | undefined;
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
      className="tpl-sheet-card"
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
      <div className="tpl-sc-head">
        <span className="tpl-sc-ic" aria-hidden="true">
          {tpl.icon || "📝"}
        </span>
        <span className="tpl-sc-id">
          <h3>{tpl.name}</h3>
          {tpl.description && <p>{tpl.description}</p>}
        </span>
        <DropdownMenu
          onOpenChange={(open) => {
            if (!open) setDeleteArmed(false);
          }}
        >
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon"
              type="button"
              className="icon-btn tpl-sc-more size-[30px] shrink-0 rounded-md text-muted-foreground transition-[background-color,color] duration-150 hover:bg-[var(--sidebar-hover)] hover:text-foreground disabled:opacity-40 [&.on]:text-[var(--brand3)] [&_svg:not([class*='size-'])]:size-auto"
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
      <div className="tpl-proof">
        <p className="tpl-proof-title">{generatedTitle}</p>
        {tpl.tags.length > 0 && (
          <div className="tpl-proof-tags">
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
      <div className="tpl-sc-foot">
        <span className="tpl-sc-meta">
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
          className="btn btn-ghost h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)]"
          onClick={(event) => {
            event.stopPropagation();
            onEdit();
          }}
        >
          {tr(lang, "编辑", "Edit")}
        </Button>
        <Button variant="default"
          type="button"
          className="btn btn-primary h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto bg-primary text-primary-foreground shadow-[var(--shadow-sm)] hover:opacity-[0.88]"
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
