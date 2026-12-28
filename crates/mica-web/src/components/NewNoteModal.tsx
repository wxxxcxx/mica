import { useEffect, useMemo, useRef, useState } from "react";
import { Check, FileText, LayoutTemplate, PenLine, Search, Tag } from "lucide-react";
import { apiClient } from "@/lib/api";
import type { TemplateInfo } from "@/lib/types";
import { useTranslation } from "@/app/preferences";
import { useToast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { stripFrontmatter } from "@/lib/markdown";
import { resolveTemplateVars } from "@/lib/templateFields";
import { Modal } from "./ui";
import { DelayedSkeleton, PreviewLinesSkeleton } from "@/components/LoadingSkeleton";
import { Button } from "@/components/ui/button";

/**
 * 新建笔记（设计稿 openTemplatePicker）：先选模板，空白笔记默认选中；
 * 搜索 + 左列表（图标/名称/描述/默认徽标/勾选）+ 右预览样张；
 * ↑↓ 切换、Enter 创建、双击直接创建。没有标题输入框——标题由
 * 空白「无标题」或模板 title_format 生成，创建后在编辑页改。
 */
export function NewNoteModal({
  open,
  folder,
  templates,
  busy,
  presetTemplate,
  onClose,
  onCreate,
  onManageTemplates,
}: {
  open: boolean;
  folder: string;
  templates: TemplateInfo[];
  busy?: boolean;
  /** Preselect this template (gallery "use"); blank stays the default otherwise. */
  presetTemplate?: string;
  onClose: () => void;
  /** title 为 undefined 时由模板 title_format 生成 */
  onCreate: (template: string, title: string | undefined, clipboard?: string) => void;
  onManageTemplates?: () => void;
}) {
  const { lang, t } = useTranslation();
  const toast = useToast();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState("");
  const [readingClipboard, setReadingClipboard] = useState(false);
  const [previewBody, setPreviewBody] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const wasOpenRef = useRef(false);
  useEffect(() => {
    // Reset only on the open transition: a background refresh replacing
    // the templates array must not clear the user's selection.
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    setQuery("");
    setSelected(presetTemplate && templates.some((t) => t.name === presetTemplate) ? presetTemplate : "");
    if (window.innerWidth > 767) {
      const timer = window.setTimeout(() => searchRef.current?.focus(), 40);
      return () => window.clearTimeout(timer);
    }
  }, [open, presetTemplate, templates]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return templates;
    return templates.filter((t) =>
      `${t.name} ${t.description ?? ""} ${t.tags.join(" ")}`.toLowerCase().includes(q),
    );
  }, [templates, query]);

  const tpl = selected ? (templates.find((t) => t.name === selected) ?? null) : null;
  const blankTitle = t("无标题", "Untitled");
  const previewTitle = !tpl
    ? blankTitle
    : tpl.title_format
      ? resolveTitleFormat(tpl.title_format)
      : tpl.name;

  useEffect(() => {
    if (!open || !tpl) {
      setPreviewBody(null);
      return;
    }
    let cancelled = false;
    setPreviewBody(null);
    void apiClient
      .template(tpl.name)
      .then((detail) => {
        if (!cancelled) setPreviewBody(stripFrontmatter(detail.content));
      })
      .catch(() => {
        if (!cancelled) setPreviewBody("");
      });
    return () => {
      cancelled = true;
    };
  }, [open, tpl]);

  function confirm() {
    if (busy || readingClipboard) return;
    if (!tpl) {
      onCreate("", blankTitle);
      return;
    }
    const title = tpl.title_format ? undefined : tpl.name;
    // Only read the clipboard when the template actually leaves a
    // {{clipboard}} blank; unreadable clipboard creates with it empty.
    const needsClipboard = /\{\{\s*clipboard\s*\}\}/.test(
      `${tpl.title_format ?? ""}\n${previewBody ?? ""}`,
    );
    if (!needsClipboard) {
      onCreate(tpl.name, title);
      return;
    }
    if (!navigator.clipboard?.readText) {
      onCreate(tpl.name, title, "");
      toast(t("没读到剪贴板，{{clipboard}} 已留空", "Could not read the clipboard — {{clipboard}} left empty"), "info");
      return;
    }
    setReadingClipboard(true);
    void navigator.clipboard
      .readText()
      .then((text) => onCreate(tpl.name, title, text || ""))
      .catch(() => {
        onCreate(tpl.name, title, "");
        toast(t("没读到剪贴板，{{clipboard}} 已留空", "Could not read the clipboard — {{clipboard}} left empty"), "info");
      })
      .finally(() => setReadingClipboard(false));
  }

  // Double-clicking the blank option must create a blank note even if a
  // template was selected a moment ago: `confirm` would read the stale
  // selection from before the first click of the double-click landed.
  function confirmBlank() {
    if (busy) return;
    setSelected("");
    onCreate("", blankTitle);
  }

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === "Enter") {
      event.preventDefault();
      confirm();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const ids = ["", ...visible.map((t) => t.name)];
    const idx = ids.indexOf(selected);
    const next =
      event.key === "ArrowDown"
        ? Math.min(ids.length - 1, idx + 1)
        : Math.max(0, idx - 1);
    setSelected(ids[next] ?? "");
    requestAnimationFrame(() => {
      listRef.current
        ?.querySelector(`[data-tpl-opt="${CSS.escape(ids[next] ?? "")}"]`)
        ?.scrollIntoView({ block: "nearest" });
    });
  }

  const subtitle = folder
    ? t(
        `将创建到「${folder}」· 先选模板，空白笔记是默认`,
        `Create in "${folder}" · Pick a template; blank is the default`,
      )
    : t(
        "将创建到库根目录 · 先选模板，空白笔记是默认",
        "Create at the vault root · Pick a template; blank is the default",
      );

  return (
    <Modal
      open={open}
      wide
      title={t("新建笔记", "New note")}
      subtitle={subtitle}
      onClose={onClose}
      footer={
        <>
          {onManageTemplates && (
            <Button variant="ghost"
              type="button"
              className="btn btn-ghost tpl-pick-manage h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)]"
              onClick={onManageTemplates}
            >
              <LayoutTemplate className="size-3.5" />
              {t("模板管理", "Templates")}
            </Button>
          )}
          <Button variant="ghost" type="button" className="btn btn-ghost h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)]" onClick={onClose}>
            {t("取消", "Cancel")}
          </Button>
          <Button variant="default" type="button" className="btn btn-primary h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto bg-primary text-primary-foreground shadow-[var(--shadow-sm)] hover:opacity-[0.88]" disabled={busy || readingClipboard} onClick={confirm}>
            <PenLine className="size-3.5" />
            {readingClipboard
              ? t("读取剪贴板…", "Reading clipboard…")
              : t("创建笔记", "Create note")}
          </Button>
        </>
      }
    >
      <div onKeyDown={onKeyDown}>
        <label className="tpl-pick-search">
          <Search className="size-4" />
          <input
            ref={searchRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("搜索模板…", "Search templates…")}
            aria-label={t("搜索模板", "Search templates")}
            autoComplete="off"
          />
        </label>
        <div className="tpl-picker">
          <div
            ref={listRef}
            className="tpl-pick-list"
            role="listbox"
            aria-label={t("选择模板", "Choose a template")}
          >
            <TemplateOption
              id=""
              icon="📝"
              name={t("空白笔记", "Blank note")}
              desc={t(
                "不预置标签和正文，直接开始写。",
                "No preset tags or body — just start writing.",
              )}
              isBlank
              defaultLabel={t("默认", "Default")}
              selected={selected === ""}
              onSelect={() => setSelected("")}
              onConfirm={confirmBlank}
            />
            {visible.map((t) => (
              <TemplateOption
                key={t.name}
                id={t.name}
                icon={t.icon || "📄"}
                name={t.name}
                desc={t.description ?? ""}
                selected={selected === t.name}
                onSelect={() => setSelected(t.name)}
                onConfirm={() => {
                  setSelected(t.name);
                  if (!busy) onCreate(t.name, t.title_format ? undefined : t.name);
                }}
              />
            ))}
            {visible.length === 0 && (
              <div className="tpl-pick-empty">
                {t("没有符合条件的模板", "No matching templates")}
                <br />
                {t(
                  "仍可创建空白笔记，或去模板管理新建。",
                  "You can still create a blank note, or add one in Templates.",
                )}
              </div>
            )}
          </div>
          <div className="tpl-pick-preview">
            <div className="tpl-preview">
              <div className="tpl-pv-icon" aria-hidden="true">
                {tpl ? tpl.icon || "📄" : "📝"}
              </div>
              <p className="tpl-pv-title">{previewTitle}</p>
              {!tpl ? (
                <p className="tpl-pv-blank">
                  {t(
                    "空白笔记：没有预置标签和正文，创建后直接写。",
                    "Blank note: no preset tags or body. Create it and start writing.",
                  )}
                </p>
              ) : (
                <>
                  <div className="tpl-pv-props">
                    {tpl.tags.length > 0 && (
                      <div className="tpl-pv-prop">
                        <span className="k">
                          <Tag className="size-3.5" />
                          {t("标签", "Tags")}
                        </span>
                        <span className="v">
                          {tpl.tags.map((tag) => (
                            <span key={tag} className="badge inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-[3px] text-[11.5px] leading-none font-medium whitespace-nowrap text-secondary-foreground [&.green]:bg-[rgba(15,123,108,0.13)] [&.green]:text-[#0f7b6c] dark:[&.green]:text-[#4cc2ab] [&.amber]:bg-[rgba(245,158,11,0.15)] [&.amber]:text-[#b45309] dark:[&.amber]:text-[#fbbf24]">
                              #{tag}
                            </span>
                          ))}
                        </span>
                      </div>
                    )}
                    <div className="tpl-pv-prop">
                      <span className="k">
                        <FileText className="size-3.5" />
                        {t("源文件", "File")}
                      </span>
                      <span className="v mono">
                        {(folder ? `${folder}/` : "") + previewTitle}.md
                      </span>
                    </div>
                  </div>
                  <div className="tpl-pv-body">
                    {previewBody === null ? (
                      <DelayedSkeleton>
                        <PreviewLinesSkeleton />
                      </DelayedSkeleton>
                    ) : previewBody.trim() ? (
                      resolveTemplateVars(previewBody, lang, previewTitle)
                        .split("\n")
                        .filter((line) => line.trim())
                        .slice(0, 24)
                        .map((line, i) => {
                          const heading = line.match(/^(#{1,3})\s+(.*)$/);
                          if (heading)
                            return (
                              <p key={i} className={`tpl-pv-h${heading[1].length}`}>
                                {heading[2]}
                              </p>
                            );
                          const parts = line.split("\uE000");
                          return (
                            <p key={i}>
                              {parts.map((part, partIndex) => (
                                <span key={partIndex}>
                                  {part}
                                  {partIndex < parts.length - 1 && <span className="tpl-caret" aria-hidden="true" />}
                                </span>
                              ))}
                            </p>
                          );
                        })
                    ) : (
                      <p className="tpl-pv-blank">
                        {t("这个模板没有正文骨架。", "This template has no body skeleton.")}
                      </p>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
}

function TemplateOption({
  id,
  icon,
  name,
  desc,
  isBlank,
  defaultLabel,
  selected,
  onSelect,
  onConfirm,
}: {
  id: string;
  icon: string;
  name: string;
  desc: string;
  isBlank?: boolean;
  defaultLabel?: string;
  selected: boolean;
  onSelect: () => void;
  onConfirm: () => void;
}) {
  return (
    <button
      type="button"
      className={cn("tpl-opt", selected && "sel")}
      data-tpl-opt={id}
      role="option"
      aria-selected={selected}
      onClick={onSelect}
      onDoubleClick={onConfirm}
    >
      <span className="o-ic" aria-hidden="true">
        {icon}
      </span>
      <span className="o-main">
        <span className="o-t">
          <span>{name}</span>
          {isBlank && <span className="badge inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-[3px] text-[11.5px] leading-none font-medium whitespace-nowrap text-secondary-foreground [&.green]:bg-[rgba(15,123,108,0.13)] [&.green]:text-[#0f7b6c] dark:[&.green]:text-[#4cc2ab] [&.amber]:bg-[rgba(245,158,11,0.15)] [&.amber]:text-[#b45309] dark:[&.amber]:text-[#fbbf24]">{defaultLabel}</span>}
        </span>
        {desc && <span className="o-d">{desc}</span>}
      </span>
      <span className="o-check">
        <Check className="size-4" />
      </span>
    </button>
  );
}

function resolveTitleFormat(format: string): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  return (
    format
      .replace(/\{\{\s*date(?::[^}]*)?\}\}/g, date)
      .replace(/\{\{\s*time(?::[^}]*)?\}\}/g, time)
      .replace(/\{\{\s*datetime(?::[^}]*)?\}\}/g, `${date} ${time}`)
      .replace(/\{\{[^}]*\}\}/g, "")
      .trim() || format
  );
}
