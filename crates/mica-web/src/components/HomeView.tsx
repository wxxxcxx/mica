import { useRef, useState } from "react";
import { useReducedMotion } from "motion/react";
import { AnimatedListItem } from "@/components/ui/animated-list";
import { Badge } from "@/components/ui/badge";
import { BlurFade } from "@/components/ui/blur-fade";
import { MagicCard } from "@/components/ui/magic-card";
import { NumberTicker } from "@/components/ui/number-ticker";
import { RippleButton } from "@/components/ui/ripple-button";
import { ArrowRight, Clock, FilePlus2, FileText, Inbox, Link2, PenLine, Tag, Zap } from "lucide-react";
import type { ActivityEvent, AuditReport, InboxItem, NoteSummary, TagMetadata } from "@/lib/types";
import { healthIssueCount } from "@/lib/health";
import type { Lang } from "@/lib/i18n";
import { tr } from "@/lib/i18n";
import type { Prefs } from "@/lib/prefs";
import { formatDisplay } from "@/lib/format";
import { apiClient, encodePath } from "@/lib/api";
import { coverPresetOf } from "@/lib/presets";
import { cn } from "@/lib/utils";
import { HomeDataSkeleton, useDelayedSkeleton } from "@/components/LoadingSkeleton";

export function HomeView({
  lang,
  prefs,
  nickname,
  dataReady,
  notes,
  tags,
  inboxCount,
  audit,
  activity,
  onOpenNote,
  onOpenTag,
  onNavigate,
  onOpenSearch,
  onCaptured,
  onToast,
  onNewNote,
}: {
  lang: Lang;
  prefs: Prefs;
  nickname: string;
  dataReady: boolean;
  notes: NoteSummary[];
  tags: TagMetadata[];
  inboxCount: number;
  audit: AuditReport | null;
  activity: ActivityEvent[];
  onOpenNote: (path: string) => void;
  onOpenTag: (tag: string) => void;
  onNavigate: (view: "inbox" | "health" | "settings" | "files") => void;
  onOpenSearch: () => void;
  onCaptured: (item: InboxItem) => void;
  onToast: (text: string, tone?: "info" | "error" | "success") => void;
  onNewNote: () => void;
}) {
  const reducedMotion = useReducedMotion();
  const showSkeleton = useDelayedSkeleton(!dataReady);
  const [quick, setQuick] = useState("");
  const quickInputRef = useRef<HTMLInputElement>(null);
  const [capturing, setCapturing] = useState(false);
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

  async function capture() {
    const text = quick.trim();
    if (!text) {
      // Design quickCreate: an empty capture click focuses the input.
      quickInputRef.current?.focus();
      return;
    }
    setCapturing(true);
    try {
      const item = await apiClient.capture({ text });
      setQuick("");
      onCaptured(item);
      onToast(tr(lang, "已捕获到收件箱", "Captured to inbox"), "success");
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Capture failed", "error");
    } finally {
      setCapturing(false);
    }
  }

  if (dataReady && notes.length === 0) {
    return (
      <div className="home">
        <BlurFade duration={reducedMotion ? 0 : 0.4} offset={8}>
          <h1 className="greet">{tr(lang, "空库，先写第一篇", "Your vault is empty — start with a note")}</h1>
          <p className="sub">
            {tr(
              lang,
              "不用做任何设置就能开始，笔记就是普通 Markdown 文件，随时能带走。",
              "No setup needed. Notes are plain Markdown files you can take with you anytime.",
            )}
          </p>
        </BlurFade>
        <div className="empty-state">
          <div className="empty-icon">🪨</div>
          <h3>{tr(lang, "还没有笔记", "No notes yet")}</h3>
          <p>
            {tr(
              lang,
              "新建第一篇，或先把想法捕获进收件箱，之后再整理成笔记。",
              "Create your first note, or capture a quick thought into the inbox to organize later.",
            )}
          </p>
          <div className="empty-actions">
            <RippleButton type="button" className="btn btn-primary ripple-btn" onClick={onNewNote}>
              <FilePlus2 className="size-4" /> {tr(lang, "新建第一篇", "New note")}
            </RippleButton>
            <button type="button" className="btn btn-outline" onClick={() => onNavigate("inbox")}>
              <Inbox className="size-4" /> {tr(lang, "去收件箱捕获", "Open inbox")}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="home">
      <BlurFade duration={reducedMotion ? 0 : 0.4} offset={8}>
        <h1 className="greet">
          {greeting}
          {lang === "zh" ? "，" : ", "}
          {nickname}
        </h1>
        <p className="sub">{tr(lang, "今天想写点什么？", "What would you like to write today?")}</p>
      </BlurFade>
      <div className="quick">
        <PenLine className="size-4" />
        <input
          ref={quickInputRef}
          value={quick}
          onChange={(e) => setQuick(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void capture();
          }}
          placeholder={tr(lang, "快速捕获：写一句话，回车放进收件箱…", "Quick capture: jot a line and press Enter for the inbox…")}
          aria-label={tr(lang, "快速捕获", "Quick capture")}
        />
        <RippleButton type="button" className="btn btn-primary ripple-btn" onClick={() => void capture()} disabled={capturing} aria-busy={capturing || undefined}>
          {capturing ? tr(lang, "捕获中…", "Capturing…") : tr(lang, "捕获", "Capture")}
        </RippleButton>
      </div>

      {!dataReady ? (
        showSkeleton && <HomeDataSkeleton lang={lang} />
      ) : (
        <>
      <div className="stat-grid">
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

      <div className="home-cols">
        <div>
          <h2 className="sec-h">
            <Clock className="size-4" /> {tr(lang, "最近编辑", "Recently edited")}
            <span className="sp" />
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              onClick={() => {
                // Phone: all notes is the files page. Wider: the
                // sidebar tree is resident, so jump via search.
                if (window.matchMedia("(max-width: 767px)").matches) onNavigate("files");
                else onOpenSearch();
              }}
            >
              {tr(lang, "全部笔记", "All notes")} <ArrowRight className="size-3.5" />
            </button>
          </h2>
          <div className="card-grid">
            {recent.map((note, index) => (
              <BlurFade
                key={note.path}
                duration={reducedMotion ? 0 : 0.4}
                delay={reducedMotion ? 0 : index * 0.06}
                offset={8}
                className="min-w-0"
              >
              <MagicCard
                className="recent-magic-card rounded-[13px]"
                gradientSize={240}
                gradientFrom="var(--brand1)"
                gradientTo="var(--brand2)"
                gradientColor="var(--cover-a)"
                gradientOpacity={1}
              >
              <button type="button" className="magic-card" onClick={() => onOpenNote(note.path)}>
                {note.cover && (coverPresetOf(note.cover) ? (
                  <div className="mc-cover" style={{ background: coverPresetOf(note.cover)?.background }} aria-hidden="true" />
                ) : (
                  <img className="mc-cover" src={note.cover.startsWith("http") ? note.cover : `/api/asset/${encodePath(note.cover)}`} alt="" loading="lazy" onError={(e) => ((e.target as HTMLImageElement).style.display = "none")} />
                ))}
                <div className="mc-icon">{note.icon || "📄"}</div>
                <div className="mc-title">{note.title || note.path}</div>
                {note.excerpt && <div className="mc-excerpt">{note.excerpt}</div>}
                {!!note.aliases?.length && (
                  <div className="mc-alias">
                    {tr(lang, "别名：", "Aliases: ")}
                    {note.aliases.slice(0, 3).join(tr(lang, "、", ", "))}
                    {note.aliases.length > 3 ? "…" : ""}
                  </div>
                )}
                <div className="mc-meta">
                  {note.tags.slice(0, 2).map((tag) => (
                    <span key={tag} className="tag-badge tier-sm">
                      #{tag}
                    </span>
                  ))}
                  <span className="mc-time">{formatDisplay(note.updated ?? note.created, prefs)}</span>
                </div>
              </button>
              </MagicCard>
              </BlurFade>
            ))}
          </div>

          <h2 className="sec-h sec-h-tags">
            <Tag className="size-4" /> {tr(lang, "热门标签", "Popular tags")}
          </h2>
          <div className="tag-cloud">
            {(showAllTags ? sortedTags : sortedTags.slice(0, 6)).map((tag) => (
              <button
                key={tag.tag}
                type="button"
                className="tag-badge tier-md"
                title={`#${tag.tag} · ${tr(lang, `${tag.count} 篇`, `${tag.count} notes`)}`}
                aria-label={`${tr(lang, "搜索标签", "Search tag")} #${tag.tag}，${tr(lang, `${tag.count} 篇`, `${tag.count} notes`)}`}
                onClick={() => onOpenTag(tag.tag)}
              >
                #{tag.tag} <span className="t-cnt">{tag.count}</span>
              </button>
            ))}
            {sortedTags.length > 6 && (
              <button
                type="button"
                className="tag-badge tier-md tag-cloud-more"
                aria-expanded={showAllTags}
                onClick={() => setShowAllTags((v) => !v)}
              >
                {showAllTags
                  ? tr(lang, "收起", "Less")
                  : tr(lang, `更多 +${sortedTags.length - 6}`, `More +${sortedTags.length - 6}`)}
              </button>
            )}
            {tags.length === 0 && <span className="muted-text">{tr(lang, "还没有标签", "No tags yet")}</span>}
          </div>
        </div>

        <div>
          <h2 className="sec-h">
            <Zap className="size-4" /> {tr(lang, "库动态", "Activity")}
          </h2>
          <div className="act-list">
            {activity.length === 0 && (
              <span className="muted-text">{tr(lang, "还没有动态", "No activity yet")}</span>
            )}
            {activity.slice(0, 8).map((event, index) => (
              <AnimatedListItem key={`${event.note_id}-${event.kind}-${event.timestamp}-${index}`}>
              <button
                type="button"
                className="act-item w-full"
                onClick={() => onOpenNote(event.note_id)}
              >
                <span className="a-ic" aria-hidden="true">
                  {event.kind === "created" ? <FilePlus2 className="size-[13px]" /> : <PenLine className="size-[13px]" />}
                </span>
                <span className="min-w-0 flex-1 text-left">
                  <span className="a-title block truncate">{event.title || event.note_id}</span>
                  <span className="a-t block truncate">
                    {event.kind === "created" ? tr(lang, "新建", "Created") : tr(lang, "更新", "Updated")} · {formatDisplay(event.timestamp, prefs)}
                  </span>
                </span>
              </button>
              </AnimatedListItem>
            ))}
          </div>
          <div className="index-card home-index-card">
            <div className="row">
              <span className="dot-live" />
              <span className="font-semibold">{tr(lang, "文件变化自动更新中", "Watching file changes")}</span>
            </div>
            <div className="health-card-sub">
              {tr(lang, "变化自动纳入 · 需要时手动重建", "Changes update automatically · rebuild when needed")}
            </div>
          </div>
          <button type="button" className="index-card health-card home-health-card" onClick={() => onNavigate("health")}>
            <span className="row">
              <span className="font-semibold">{tr(lang, "库健康", "Vault health")}</span>
              <Badge variant="secondary" className={cn("badge", healthTotal ? "amber" : "green")}>
                {healthTotal ? tr(lang, `${healthTotal} 项待处理`, `${healthTotal} item(s)`) : tr(lang, "无问题", "All clear")}
              </Badge>
            </span>
            <span className="health-card-sub">
              {tr(lang, "死链 · 孤儿 · 缺失附件 · 解析错误", "Broken links · orphans · missing assets · parse errors")}
            </span>
            {audit && (
              <span className="health-card-detail">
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
    <div className="stat-card">
      <div className="stat-num">
        {reducedMotion ? (
          value.toLocaleString()
        ) : (
          <NumberTicker value={value} className="tracking-normal text-inherit dark:text-inherit" />
        )}
      </div>
      <div className="stat-label">
        {icon}
        {label}
      </div>
      <span className={cn("badge stat-delta", tone)}>{delta}</span>
    </div>
  );
}
