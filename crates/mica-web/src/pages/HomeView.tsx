import { useVaultContext, useNavigationContext, useSessionContext } from "@/app/context";
import { usePreferences } from "@/app/preferences";
import { useToast } from "@/lib/toast";
import { useIsMobile } from "@/lib/useMediaQuery";
import { useState } from "react";
import { useReducedMotion } from "motion/react";
import { Badge } from "@/components/ui/badge";
import { BlurFade } from "@/components/ui/blur-fade";
import { MagicCard } from "@/components/ui/magic-card";
import { NumberTicker } from "@/components/ui/number-ticker";
import { RippleButton } from "@/components/ui/ripple-button";
import { ArrowRight, Clock, FilePlus2, FileText, Inbox, Link2, Star, Tag } from "lucide-react";
import type { InboxItem } from "@/lib/types";
import { healthIssueCount } from "@/lib/health";
import { tr } from "@/lib/i18n";
import { formatDisplay } from "@/lib/format";
import { apiClient, assetUrl } from "@/lib/api";
import { coverPresetOf } from "@/lib/presets";
import { cn } from "@/lib/utils";
import { errorMessage } from "@/lib/errorMessage";
import { HomeDataSkeleton, useDelayedSkeleton } from "@/components/LoadingSkeleton";
import { CaptureBar } from "@/components/CaptureBar";
import {
  badgeTealClass,
  badgeVioletClass,
  cardGridClass,
  emptyActionsClass,
  emptyIconClass,
  emptyStateHomeClass,
  favIconClass,
  favItemClass,
  favListClass,
  favTimeClass,
  favTitleClass,
  greetClass,
  healthCardDetailClass,
  healthCardSubClass,
  healthRowClass,
  homeClass,
  homeColsClass,
  homeHealthCardClass,
  homeIndexCardClass,
  homeIndexRowClass,
  homeTagBadgeClass,
  homeTagCloudClass,
  magicCardClass,
  mcAliasClass,
  mcExcerptClass,
  mcIconClass,
  mcMetaClass,
  mcTimeClass,
  mcTitleClass,
  recentMagicCardClass,
  secHBtnClass,
  secHClass,
  statCardClass,
  statDeltaClass,
  statGridClass,
  statLabelClass,
  statNumClass,
  subClass,
  tagCountClass,
} from "@/lib/homeEditorClasses";
import { Button } from "@/components/ui/button";

export function HomeView() {
  const vault = useVaultContext();
  const navigation = useNavigationContext();
  const session = useSessionContext();
  const { collectionReady, notes, tags, inboxCount, audit } = vault;
  const { lang, prefs } = usePreferences();
  const isMobile = useIsMobile();
  const dataReady = collectionReady.notes && collectionReady.tags && collectionReady.audit && collectionReady.inbox;
  const nickname = session.auth?.nickname || session.auth?.username || "Mica";
  const onOpenNote = navigation.openNote;
  const onOpenTag = navigation.openTagSearch;
  const onNavigate = navigation.navigate;
  const onOpenSearch = () => navigation.openSearch("");
  const onCaptured = (item: InboxItem) => {
    void vault.invalidateData();
    if (prefs.captureOpen) navigation.openNote(item.path);
  };
  const onToast = useToast();
  const onNewNote = navigation.openNewNote;
  const reducedMotion = useReducedMotion();
  const showSkeleton = useDelayedSkeleton(!dataReady);
  const [showAllTags, setShowAllTags] = useState(false);
  const hour = new Date().getHours();
  const greeting =
    hour < 6
      ? tr(lang, "夜深了", "Working late")
      : hour < 12
        ? tr(lang, "早上好", "Good morning")
        : hour < 18
          ? tr(lang, "下午好", "Good afternoon")
          : tr(lang, "晚上好", "Good evening");
  const recent = [...notes]
    .sort((a, b) => (b.updated ?? b.created ?? "").localeCompare(a.updated ?? a.created ?? ""))
    .slice(0, 6);
  const linkCount = notes.reduce((sum, note) => sum + (note.links?.length ?? 0), 0);
  const tagCount = tags.length;
  const frequentTagCount = tags.filter((tag) => tag.count >= 3).length;
  const sortedTags = [...tags].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  const healthTotal = healthIssueCount(audit);
  const favorites = notes
    .filter((note) => note.favorite)
    .sort((a, b) => (b.updated ?? b.created ?? "").localeCompare(a.updated ?? a.created ?? ""))
    .slice(0, 8);

  async function capture(text: string) {
    try {
      const item = await apiClient.capture({ text });
      onCaptured(item);
      onToast(tr(lang, "已捕获到收件箱", "Captured to inbox"), "success");
    } catch (err) {
      onToast(errorMessage(err, "Capture failed"), "error");
      throw err;
    }
  }

  if (collectionReady.notes && notes.length === 0) {
    return (
      <div className={homeClass}>
        <BlurFade duration={reducedMotion ? 0 : 0.4} offset={8}>
          <h1 className={greetClass}>{tr(lang, "空库，先写第一篇", "Your vault is empty — start with a note")}</h1>
          <p className={subClass}>
            {tr(
              lang,
              "不用做任何设置就能开始，笔记就是普通 Markdown 文件，随时能带走。",
              "No setup needed. Notes are plain Markdown files you can take with you anytime.",
            )}
          </p>
        </BlurFade>
        <div className={emptyStateHomeClass}>
          <div className={emptyIconClass}>🪨</div>
          <h3>{tr(lang, "还没有笔记", "No notes yet")}</h3>
          <p>
            {tr(
              lang,
              "新建第一篇，或先把想法捕获进收件箱，之后再整理成笔记。",
              "Create your first note, or capture a quick thought into the inbox to organize later.",
            )}
          </p>
          <div className={emptyActionsClass}>
            <RippleButton type="button" className="btn btn-primary ripple-btn h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto bg-primary text-primary-foreground shadow-[var(--shadow-sm)] hover:opacity-[0.88]" onClick={onNewNote}>
              <FilePlus2 className="size-4" /> {tr(lang, "新建第一篇", "New note")}
            </RippleButton>
            <Button variant="outline" type="button" className="btn btn-outline h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent" onClick={() => onNavigate("inbox")}>
              <Inbox className="size-4" /> {tr(lang, "去收件箱捕获", "Open inbox")}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={homeClass}>
      <BlurFade duration={reducedMotion ? 0 : 0.4} offset={8}>
        <h1 className={greetClass}>
          {greeting}
          {lang === "zh" ? "，" : ", "}
          {nickname}
        </h1>
        <p className={subClass}>{tr(lang, "今天想写点什么？", "What would you like to write today?")}</p>
      </BlurFade>
      <CaptureBar onCapture={capture} />

      {!dataReady ? (
        showSkeleton && <HomeDataSkeleton />
      ) : (
        <>
      <div className={statGridClass}>
        {[
          { icon: <FileText className="size-[13px]" />, value: notes.length, label: tr(lang, "篇笔记", "Notes"), tone: "green" as const, delta: tr(lang, "全库", "Vault") },
          { icon: <Link2 className="size-[13px]" />, value: linkCount, label: tr(lang, "条双链", "Links"), tone: "teal" as const, delta: tr(lang, "链接图", "Link graph") },
          { icon: <Tag className="size-[13px]" />, value: tagCount, label: tr(lang, "个标签", "Tags"), tone: "violet" as const, delta: tr(lang, `${frequentTagCount} 个常用`, `${frequentTagCount} frequent`) },
          { icon: <Inbox className="size-[13px]" />, value: inboxCount, label: tr(lang, "篇待整理", "In inbox"), tone: "amber" as const, delta: tr(lang, "收件箱", "Inbox") },
        ].map((stat, index) => (
          <BlurFade key={stat.label} duration={reducedMotion ? 0 : 0.4} delay={reducedMotion ? 0 : index * 0.06} offset={8}>
            <StatCard {...stat} />
          </BlurFade>
        ))}
      </div>

      <div className={homeColsClass}>
        <div>
          <h2 className={secHClass}>
            <Clock className="size-4" /> {tr(lang, "最近编辑", "Recently edited")}
            <span className="sp flex-1" />
            <Button variant="ghost"
              type="button"
              className={cn("btn btn-ghost btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)] h-[27px] px-2 text-xs", secHBtnClass)}
              onClick={() => {
                // Phone: all notes is the files page. Wider: the
                // sidebar tree is resident, so jump via search.
                if (isMobile) onNavigate("files");
                else onOpenSearch();
              }}
            >
              {tr(lang, "全部笔记", "All notes")} <ArrowRight className="size-3.5" />
            </Button>
          </h2>
          <div className={cardGridClass}>
            {recent.map((note, index) => (
              <BlurFade
                key={note.path}
                duration={reducedMotion ? 0 : 0.4}
                delay={reducedMotion ? 0 : index * 0.06}
                offset={8}
                className="min-w-0"
              >
              <MagicCard
                className={cn(recentMagicCardClass, "rounded-[13px]")}
                gradientSize={240}
                gradientFrom="var(--brand1)"
                gradientTo="var(--brand2)"
                gradientColor="var(--cover-a)"
                gradientOpacity={1}
              >
              <button type="button" className={magicCardClass} onClick={() => onOpenNote(note.path)}>
                {note.cover && (coverPresetOf(note.cover) ? (
                  <div className="mc-cover" style={{ background: coverPresetOf(note.cover)?.background }} aria-hidden="true" />
                ) : (
                  <img className="mc-cover" src={note.cover.startsWith("http") ? note.cover : assetUrl(note.cover)} alt="" loading="lazy" onError={(e) => ((e.target as HTMLImageElement).style.display = "none")} />
                ))}
                <div className={mcIconClass}>{note.icon || "📄"}</div>
                <div className={mcTitleClass}>{note.title || note.path}</div>
                {note.excerpt && <div className={mcExcerptClass}>{note.excerpt}</div>}
                {!!note.aliases?.length && (
                  <div className={mcAliasClass}>
                    {tr(lang, "别名：", "Aliases: ")}
                    {note.aliases.slice(0, 3).join(tr(lang, "、", ", "))}
                    {note.aliases.length > 3 ? "…" : ""}
                  </div>
                )}
                <div className={mcMetaClass}>
                  {note.tags.slice(0, 2).map((tag) => (
                    <span key={tag} className="tag-badge tier-sm inline-flex items-center gap-1 rounded-full border border-transparent bg-secondary px-[7px] py-0.5 text-[11.5px] whitespace-nowrap text-secondary-foreground hover:border-[color:var(--border-strong)] [&>span]:text-[10px] [&>span]:text-muted-foreground [&.tier-xl]:text-[13px] [&.tier-lg]:text-xs [&.tier-md]:text-[11.5px] [&.tier-sm]:text-[10.5px] [&.active]:bg-primary [&.active]:text-primary-foreground">
                      #{tag}
                    </span>
                  ))}
                  <span className={mcTimeClass}>{formatDisplay(note.updated ?? note.created, prefs)}</span>
                </div>
              </button>
              </MagicCard>
              </BlurFade>
            ))}
          </div>

          <h2 className={cn(secHClass, "sec-h-tags mt-[30px]")}>
            <Tag className="size-4" /> {tr(lang, "热门标签", "Popular tags")}
          </h2>
          <div className={cn("tag-cloud flex flex-wrap gap-1 px-1.5 pt-0.5 pb-1.5", homeTagCloudClass)}>
            {(showAllTags ? sortedTags : sortedTags.slice(0, 6)).map((tag) => (
              <button
                key={tag.tag}
                type="button"
                className={cn("tag-badge tier-md inline-flex items-center gap-1 rounded-full border border-transparent bg-secondary px-[7px] py-0.5 text-[11.5px] whitespace-nowrap text-secondary-foreground hover:border-[color:var(--border-strong)] [&>span]:text-[10px] [&>span]:text-muted-foreground [&.tier-xl]:text-[13px] [&.tier-lg]:text-xs [&.tier-md]:text-[11.5px] [&.tier-sm]:text-[10.5px] [&.active]:bg-primary [&.active]:text-primary-foreground", homeTagBadgeClass)}
                title={`#${tag.tag} · ${tr(lang, `${tag.count} 篇`, `${tag.count} notes`)}`}
                aria-label={`${tr(lang, "搜索标签", "Search tag")} #${tag.tag}，${tr(lang, `${tag.count} 篇`, `${tag.count} notes`)}`}
                onClick={() => onOpenTag(tag.tag)}
              >
                #{tag.tag} <span className={tagCountClass}>{tag.count}</span>
              </button>
            ))}
            {sortedTags.length > 6 && (
              <button
                type="button"
                className={cn("tag-badge tier-md inline-flex items-center gap-1 rounded-full border border-transparent bg-secondary px-[7px] py-0.5 text-[11.5px] whitespace-nowrap text-secondary-foreground hover:border-[color:var(--border-strong)] [&>span]:text-[10px] [&>span]:text-muted-foreground [&.tier-xl]:text-[13px] [&.tier-lg]:text-xs [&.tier-md]:text-[11.5px] [&.tier-sm]:text-[10.5px] [&.active]:bg-primary [&.active]:text-primary-foreground border-dashed border-[color:var(--border-strong)] text-muted-foreground", "tag-cloud-more", homeTagBadgeClass)}
                aria-expanded={showAllTags}
                onClick={() => setShowAllTags((v) => !v)}
              >
                {showAllTags
                  ? tr(lang, "收起", "Less")
                  : tr(lang, `更多 +${sortedTags.length - 6}`, `More +${sortedTags.length - 6}`)}
              </button>
            )}
            {tags.length === 0 && <span className="muted-text text-[12.5px] text-muted-foreground">{tr(lang, "还没有标签", "No tags yet")}</span>}
          </div>
        </div>

        <div>
          <h2 className={secHClass}>
            <Star className="size-4" /> {tr(lang, "收藏", "Favorites")}
          </h2>
          <div className={favListClass}>
            {favorites.length === 0 && (
              <span className="muted-text text-[12.5px] text-muted-foreground">{tr(lang, "还没有收藏，点笔记右上角的星标收藏", "No favorites yet — star a note to pin it here")}</span>
            )}
            {favorites.map((note) => (
              <button
                key={note.path}
                type="button"
                className={cn(favItemClass, "w-full")}
                onClick={() => onOpenNote(note.path)}
              >
                <span className={favIconClass} aria-hidden="true">{note.icon || "📄"}</span>
                <span className="min-w-0 flex-1 text-left">
                  <span className={cn(favTitleClass, "block truncate")}>{note.title || note.path}</span>
                  <span className={cn(favTimeClass, "block truncate")}>{formatDisplay(note.updated ?? note.created, prefs)}</span>
                </span>
              </button>
            ))}
          </div>
          <div className={cn("index-card home-index-card mx-0.5 my-1.5 flex w-full flex-col gap-1.5 rounded-[9px] border border-[color:var(--border)] bg-card px-2.5 py-[9px] text-left text-xs shadow-[var(--shadow-sm)]", homeIndexCardClass)}>
            <div className={homeIndexRowClass}>
              <span className="dot-live size-[7px] shrink-0 rounded-full bg-[#0f7b6c] [&.busy]:animate-[dot-pulse_1.2s_infinite] [&.busy]:bg-[var(--brand1)] [&.warn]:bg-[var(--brand3)]" />
              <span className="font-semibold">{tr(lang, "文件变化自动更新中", "Watching file changes")}</span>
            </div>
            <div className={healthCardSubClass}>
              {tr(lang, "变化自动纳入 · 需要时手动重建", "Changes update automatically · rebuild when needed")}
            </div>
          </div>
          <button type="button" className={cn("index-card health-card home-health-card mx-0.5 my-1.5 flex w-full flex-col gap-1.5 rounded-[9px] border border-[color:var(--border)] bg-card px-2.5 py-[9px] text-left text-xs shadow-[var(--shadow-sm)]", homeHealthCardClass)} onClick={() => onNavigate("health")}>
            <span className={healthRowClass}>
              <span className="font-semibold">{tr(lang, "库健康", "Vault health")}</span>
              <Badge variant="secondary" className={cn("badge inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-[3px] text-[11.5px] leading-none font-medium whitespace-nowrap text-secondary-foreground [&.green]:bg-[rgba(15,123,108,0.13)] [&.green]:text-[#0f7b6c] dark:[&.green]:text-[#4cc2ab] [&.amber]:bg-[rgba(245,158,11,0.15)] [&.amber]:text-[#b45309] dark:[&.amber]:text-[#fbbf24]", healthTotal ? "amber" : "green")}>
                {healthTotal ? tr(lang, `${healthTotal} 项待处理`, `${healthTotal} item(s)`) : tr(lang, "无问题", "All clear")}
              </Badge>
            </span>
            <span className={healthCardSubClass}>
              {tr(lang, "死链 · 孤儿 · 缺失附件 · 解析错误", "Broken links · orphans · missing assets · parse errors")}
            </span>
            {audit && (
              <span className={healthCardDetailClass}>
                {tr(lang, "死链", "Broken")} {audit.summary.broken_link_count}
                {" · "}
                {tr(lang, "孤儿", "Orphans")} {audit.summary.orphan_count}
                {" · "}
                {tr(lang, "缺失附件", "Missing")} {audit.summary.missing_asset_count}
                {" · "}
                {tr(lang, "解析错误", "Parse errors")} {audit.summary.diagnostic_count}
              </span>
            )}
          </button>
        </div>
      </div>
        </>
      )}
    </div>
  );
}

function StatCard({
  icon,
  value,
  label,
  tone,
  delta,
}: {
  icon: React.ReactNode;
  value: number;
  label: string;
  tone: "green" | "teal" | "violet" | "amber";
  delta: string;
}) {
  const reducedMotion = useReducedMotion();
  return (
    <div className={statCardClass}>
      <div className={statNumClass}>
        {reducedMotion ? (
          value.toLocaleString()
        ) : (
          <NumberTicker value={value} className="tracking-normal text-inherit dark:text-inherit" />
        )}
      </div>
      <div className={statLabelClass}>
        {icon}
        {label}
      </div>
      <span
        className={cn(
          "badge stat-delta inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-[3px] text-[11.5px] leading-none font-medium whitespace-nowrap text-secondary-foreground [&.green]:bg-[rgba(15,123,108,0.13)] [&.green]:text-[#0f7b6c] dark:[&.green]:text-[#4cc2ab] [&.amber]:bg-[rgba(245,158,11,0.15)] [&.amber]:text-[#b45309] dark:[&.amber]:text-[#fbbf24]",
          statDeltaClass,
          tone === "teal" ? badgeTealClass : tone === "violet" ? badgeVioletClass : tone,
        )}
      >
        {delta}
      </span>
    </div>
  );
}
