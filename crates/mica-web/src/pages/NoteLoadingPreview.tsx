import { useEffect, useRef, useState } from "react";
import {
  AtSign,
  BookOpen,
  ChevronRight,
  Clock,
  FileCode2,
  History,
  ImagePlus,
  SlidersHorizontal,
  Tag,
  X,
} from "lucide-react";
import { assetUrl } from "@/lib/api";
import type { NoteSummary } from "@/lib/types";
import { tr } from "@/lib/i18n";
import { usePreferences, useTranslation } from "@/app/preferences";
import { useIsMobile } from "@/lib/useMediaQuery";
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
  coverImgClass,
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
  tagChipRemoveClass,
  titleInputClass,
} from "@/lib/homeEditorClasses";
import { coverPresetOf } from "@/lib/presets";
import { noteTitleFromPath } from "@/lib/noteLoading";
import { Skeleton } from "@/components/ui/skeleton";
import { useDelayedSkeleton } from "@/components/LoadingSkeleton";
import { Button } from "@/components/ui/button";

// Progressive note-open preview (design renderNote): the properties
// head — cover, icon, title, aliases, tags, updated time — appears
// immediately from the cached note summary while the detail request
// (the body) is still in flight, instead of the whole page waiting
// behind a full-page skeleton or a blank frame. Only the body area
// carries a skeleton, and only after the usual anti-flash delay, so
// fast loads swap straight to the editor.
//
// The markup mirrors EditorView's head structure and classes exactly
// (same cover, page-actions bar, icon, title textarea, property rows)
// so the preview -> editor swap does not shift layout or change
// edit/reading sizes. Controls are disabled: nothing here is
// editable until the real editor mounts with the saved baseline.
// Without a summary yet (cold deep link, list still loading) the
// title comes from the file stem and property values are skeleton
// bars — the head is present, never a blank page.

const BODY_LINE_WIDTHS = ["92%", "78%", "86%", "64%", "88%", "72%", "95%", "58%"];

function BodySkeleton({ excerpt }: { excerpt?: string }) {
  const { lang } = useTranslation();
  const shown = useDelayedSkeleton(true);
  return (
    <div
      data-note-body-skeleton="true"
      role="status"
      aria-busy="true"
      aria-label={tr(lang, "加载中", "Loading")}
      style={{ minHeight: 240, marginTop: 14 }}
    >
      {/* Locally cached body excerpt placeholders the body at once;
          the real body replaces it whole when the detail lands. */}
      {excerpt && (
        <p data-note-excerpt="true" style={{ margin: 0 }}>
          {excerpt}
        </p>
      )}
      {shown && (
        <div
          aria-hidden="true"
          className="flex flex-col gap-[26px] pt-[6px]"
          style={excerpt ? { marginTop: 18 } : undefined}
        >
          {[4, 4, 6].map((count, group) => (
            <div key={group} className="flex flex-col gap-[14px]">
              {Array.from({ length: count }, (_, i) => (
                <Skeleton
                  key={i}
                  style={{
                    width: BODY_LINE_WIDTHS[(group * 3 + i) % BODY_LINE_WIDTHS.length],
                    height: 13,
                  }}
                />
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function NoteLoadingPreview({
  summary,
  targetPath,
}: {
  summary: NoteSummary | null;
  targetPath: string;
}) {
  const { lang, prefs } = usePreferences();
  const isMobile = useIsMobile();
  const [propsOpen, setPropsOpen] = useState(() => !isMobile);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const title = summary?.title ?? noteTitleFromPath(targetPath);
  const cover = summary?.cover ?? "";
  const hasCover = prefs.showCover && cover.trim() !== "";
  const coverPreset = coverPresetOf(cover);
  const coverSrc =
    cover.startsWith("http://") || cover.startsWith("https://")
      ? cover
      : assetUrl(cover);

  // Match EditorView's title sizing so a wrapped title keeps its
  // height across the swap.
  useEffect(() => {
    const el = titleRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [title]);

  return (
    <div className={editorViewClass} data-note-preview={targetPath} aria-busy="true">
      <div className={pageActionsClass} aria-hidden="true">
        <Button variant="ghost" type="button" className="btn btn-ghost btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)] h-[27px] px-2 text-xs" disabled style={{ opacity: 1 }} tabIndex={-1}>
          <BookOpen className="size-3.5" />
          {tr(lang, "阅读", "Reading")}
        </Button>
        <Button variant="ghost"
          type="button"
          className={cn("btn btn-ghost btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)] h-[27px] px-2 text-xs", propsOpen && pageActionActiveClass)}
          onClick={() => setPropsOpen((v) => !v)}
          aria-expanded={propsOpen}
        >
          <SlidersHorizontal className="size-3.5" />
          {tr(lang, "属性", "Properties")}
        </Button>
        <Button variant="ghost" type="button" className="btn btn-ghost btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)] h-[27px] px-2 text-xs" disabled style={{ opacity: 1 }} tabIndex={-1}>
          <History className="size-3.5" />
          {tr(lang, "历史", "History")}
        </Button>
        <Button variant="ghost" type="button" className="btn btn-ghost btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)] h-[27px] px-2 text-xs" disabled style={{ opacity: 1 }} tabIndex={-1}>
          <FileCode2 className="size-3.5" />
          {tr(lang, "源码模式", "Source")}
        </Button>
      </div>

      <div className={editorScrollClass}>
        {hasCover && (
          <div className={coverClass}>
            {coverPreset ? (
              <div
                className="cover-preset-bg"
                style={{ background: coverPreset.background }}
                aria-hidden="true"
              />
            ) : (
              <img
                className={coverImgClass}
                src={coverSrc}
                alt=""
                onError={(e) => ((e.target as HTMLImageElement).style.display = "none")}
              />
            )}
            <div className={coverActionsClass} aria-hidden="true">
              <Button variant="ghost" type="button" className={cn("btn btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto h-[27px] px-2 text-xs", coverActionBtnClass)} disabled style={{ opacity: 1 }} tabIndex={-1}>
                {tr(lang, "更换封面", "Change cover")}
              </Button>
              <Button variant="ghost" type="button" className={cn("btn btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto h-[27px] px-2 text-xs", coverActionBtnClass)} disabled style={{ opacity: 1 }} tabIndex={-1}>
                {tr(lang, "移除", "Remove")}
              </Button>
            </div>
          </div>
        )}
        <article
          className={cn(editorPageClass, hasCover && "has-cover")}
          data-page-width={prefs.pageWidth}
          style={{
            maxWidth: prefs.pageWidth === "narrow" ? 680 : prefs.pageWidth === "wide" ? 920 : 780,
          }}
        >
          {!hasCover && prefs.showCover && (
            <div className={coverAddWrapClass} aria-hidden="true">
              <Button variant="ghost"
                type="button"
                className={cn("btn btn-ghost btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)] h-[27px] px-2 text-xs", coverAddClass)}
                disabled
                style={{ opacity: 0 }}
                tabIndex={-1}
              >
                <ImagePlus className="size-3.5" />
                {tr(lang, "添加封面", "Add cover")}
              </Button>
            </div>
          )}

          <div className={editorHeadClass} data-note-head="true">
            <div className={cn(pageIconClass, hasCover && pageIconHasCoverClass)}>
              <button
                type="button"
                className={cn(pageIconInputClass, "page-icon-button")}
                aria-label={tr(lang, "页面图标", "Page icon")}
                disabled
              >
                {summary?.icon || "🪨"}
              </button>
            </div>
            <textarea
              ref={titleRef}
              className={titleInputClass}
              value={title}
              rows={1}
              readOnly
              placeholder={tr(lang, "无标题", "Untitled")}
              aria-label={tr(lang, "标题", "Title")}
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
          {/* Not a disabled fieldset: that grays the whole head out.
              Individual controls are disabled/read-only instead, so
              locally known values render at full strength. */}
          {propsOpen && (
            <fieldset className={propsClass} id="page-props" aria-disabled="true" data-note-props="true">
              <div className={propRowClass}>
                <span className={propLabelClass}>
                  <AtSign className="size-3.5" />
                  {tr(lang, "别名", "Aliases")}
                </span>
                <div className={propValuesClass}>
                  {summary === null ? (
                    <Skeleton style={{ width: 120, height: 12 }} aria-hidden="true" />
                  ) : (
                    <>
                      {(summary.aliases ?? []).length === 0 && (
                        <span className={propEmptyClass}>{tr(lang, "暂无别名", "No aliases")}</span>
                      )}
                      {(summary.aliases ?? []).map((alias) => (
                        <span key={alias} className={cn("tag-chip alias-chip inline-flex items-center gap-1 rounded-full border border-transparent bg-secondary px-[7px] py-0.5 text-[11.5px] whitespace-nowrap text-secondary-foreground", aliasChipClass)}>
                          <button type="button" className={aliasCopyClass} disabled>
                            {alias}
                          </button>
                          <button type="button" className={tagChipRemoveClass} disabled aria-label={tr(lang, "移除别名", "Remove alias")}>
                            <X className="size-3" />
                          </button>
                        </span>
                      ))}
                      <input
                        className={cn(propInputClass, propAddClass)}
                        placeholder={tr(lang, "+ 添加别名", "+ Add alias")}
                        aria-label={tr(lang, "添加别名", "Add alias")}
                        readOnly
                      />
                    </>
                  )}
                </div>
              </div>
              <div className={propRowClass}>
                <span className={propLabelClass}>
                  <Tag className="size-3.5" />
                  {tr(lang, "标签", "Tags")}
                </span>
                <div className={propValuesClass}>
                  {summary === null ? (
                    <Skeleton style={{ width: 180, height: 12 }} aria-hidden="true" />
                  ) : (
                    <>
                      {summary.tags.map((tag) => (
                        <span key={tag} className="tag-chip inline-flex items-center gap-1 rounded-full border border-transparent bg-secondary px-[7px] py-0.5 text-[11.5px] whitespace-nowrap text-secondary-foreground">
                          <button type="button" className={aliasCopyClass} disabled>
                            #{tag}
                          </button>
                          <button type="button" className={tagChipRemoveClass} disabled aria-label={tr(lang, "移除标签", "Remove tag")}>
                            <X className="size-3" />
                          </button>
                        </span>
                      ))}
                      <input
                        className={cn(propInputClass, propAddClass)}
                        placeholder={tr(lang, "+ 添加", "+ Add")}
                        aria-label={tr(lang, "添加标签", "Add tag")}
                        readOnly
                      />
                    </>
                  )}
                </div>
              </div>
              <div className={propRowClass}>
                <span className={propLabelClass}>
                  <Clock className="size-3.5" />
                  {tr(lang, "更新时间", "Updated")}
                </span>
                <div className={propValuesClass}>
                  {summary === null ? (
                    <Skeleton style={{ width: 200, height: 12 }} aria-hidden="true" />
                  ) : (
                    <span
                      className={propTimeClass}
                      title={`created ${summary.created ?? ""} · updated ${summary.updated ?? ""}`}
                    >
                      {formatDisplay(summary.updated, prefs)}（
                      {formatDateTime(summary.updated, prefs)}）
                      {" · "}
                      {tr(lang, "创建于", "Created")} {formatDate(summary.created, prefs)}
                    </span>
                  )}
                </div>
              </div>
            </fieldset>
          )}
          <div className={propsSepClass} aria-hidden="true" />
          <BodySkeleton excerpt={summary?.excerpt} />
        </article>
      </div>
    </div>
  );
}
