import type { Prefs } from "./prefs";

function effectiveTimeZone(prefs: Prefs): string {
  if (prefs.timezone !== "system") return prefs.timezone;
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function systemTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function formatDate(value: string | null | undefined, prefs: Prefs): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  try {
    return new Intl.DateTimeFormat(prefs.language === "zh" ? "zh-CN" : "en-US", {
      timeZone: effectiveTimeZone(prefs),
      year: "numeric",
      month: prefs.language === "zh" ? "2-digit" : "short",
      day: "numeric",
    }).format(date);
  } catch {
    return value;
  }
}

export function formatDateTime(value: string | null | undefined, prefs: Prefs): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  try {
    return new Intl.DateTimeFormat(prefs.language === "zh" ? "zh-CN" : "en-US", {
      timeZone: effectiveTimeZone(prefs),
      year: "numeric",
      month: prefs.language === "zh" ? "2-digit" : "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(date);
  } catch {
    return value;
  }
}

function relativeAgo(value: string | null | undefined, prefs: Prefs): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const minutes = Math.max(0, Math.round((Date.now() - date.getTime()) / 60000));
  if (prefs.language === "zh") {
    if (minutes < 1) return "刚刚";
    if (minutes < 60) return `${minutes} 分钟前`;
    if (minutes < 1440) return `${Math.round(minutes / 60)} 小时前`;
    return `${Math.round(minutes / 1440)} 天前`;
  }
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  if (minutes < 1440) {
    const hours = Math.round(minutes / 60);
    return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  }
  const days = Math.round(minutes / 1440);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

export function formatDisplay(value: string | null | undefined, prefs: Prefs): string {
  return prefs.dateFormat === "absolute" ? formatDateTime(value, prefs) : relativeAgo(value, prefs);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function timezoneList(): [string, string][] {
  return [
    ["Asia/Shanghai", "Beijing / Shanghai"],
    ["Asia/Hong_Kong", "Hong Kong"],
    ["Asia/Taipei", "Taipei"],
    ["Asia/Singapore", "Singapore"],
    ["Asia/Tokyo", "Tokyo"],
    ["Asia/Kolkata", "Kolkata"],
    ["Europe/London", "London"],
    ["Europe/Paris", "Paris / Berlin"],
    ["America/New_York", "New York"],
    ["America/Chicago", "Chicago"],
    ["America/Denver", "Denver"],
    ["America/Los_Angeles", "Los Angeles"],
    ["Australia/Sydney", "Sydney"],
    ["UTC", "UTC"],
  ];
}

export type TimeZoneOption = { value: string; label: string; group: string; hint: string };

function utcOffsetLabel(zone: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      timeZoneName: "shortOffset",
    }).formatToParts(new Date());
    return parts.find((part) => part.type === "timeZoneName")?.value ?? "";
  } catch {
    return "";
  }
}

const COMMON_ZONES = [
  "Asia/Shanghai", "Asia/Hong_Kong", "Asia/Taipei", "Asia/Singapore",
  "Asia/Tokyo", "Europe/London", "Europe/Paris", "America/New_York",
  "America/Chicago", "America/Denver", "America/Los_Angeles",
  "Australia/Sydney", "UTC",
];

/**
 * Every IANA zone grouped by region (common zones first), each with its
 * current UTC offset as the specimen/hint for the searchable picker.
 */
const groupedTimeZonesCache = new Map<string, TimeZoneOption[]>();

export function groupedTimeZones(lang: "zh" | "en"): TimeZoneOption[] {
  const cached = groupedTimeZonesCache.get(lang);
  if (cached) return cached;
  let zones: string[] = [];
  try {
    zones = Intl.supportedValuesOf("timeZone");
  } catch {
    zones = timezoneList().map(([zone]) => zone);
  }
  const options: TimeZoneOption[] = [];
  const seen = new Set<string>();
  const push = (zone: string, group: string) => {
    if (seen.has(zone)) return;
    seen.add(zone);
    options.push({
      value: zone,
      label: zone.replace(/_/g, " "),
      group,
      hint: utcOffsetLabel(zone),
    });
  };
  for (const zone of COMMON_ZONES) {
    push(zone, lang === "zh" ? "常用" : "Common");
  }
  for (const zone of zones) {
    const region = zone.split("/")[0] ?? zone;
    push(zone, region);
  }
  groupedTimeZonesCache.set(lang, options);
  return options;
}

const MONTHS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Inbox day-group header (design dayPrefix + fmtDate): a relative day
 * label ("Today" / "昨天" / "Dec 24" / "12月24日") plus the full date.
 * `groupDate` is the backend's vault-time-zone `YYYY-MM-DD` key.
 */
export function formatInboxDay(groupDate: string, prefs: Prefs): { label: string; date: string } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(groupDate);
  if (!match) return { label: groupDate, date: groupDate };
  const [, y, m, d] = match;
  const year = Number(y);
  const month = Number(m);
  const day = Number(d);
  const date =
    prefs.language === "zh" ? groupDate : `${MONTHS_EN[month - 1]} ${day}, ${year}`;
  // "Today" in the display time zone, compared as calendar days.
  let diff: number | null = null;
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: effectiveTimeZone(prefs),
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date());
    const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
    diff = Math.round(
      (Date.UTC(year, month - 1, day) - Date.UTC(get("year"), get("month") - 1, get("day"))) / 86400000,
    );
  } catch {
    diff = null;
  }
  if (prefs.language === "zh") {
    const label =
      diff === 0 ? "今天" : diff === 1 ? "明天" : diff === -1 ? "昨天" : `${month}月${day}日`;
    return { label, date };
  }
  const label =
    diff === 0 ? "Today" : diff === 1 ? "Tomorrow" : diff === -1 ? "Yesterday" : `${MONTHS_EN[month - 1]} ${day}`;
  return { label, date };
}

/**
 * Inbox card timestamp (design): clock time plus relative age, or the
 * full date-time when the absolute date format is selected.
 */
export function formatCaptureTime(value: string | null | undefined, prefs: Prefs): string {
  if (!value) return "—";
  if (prefs.dateFormat === "absolute") return formatDateTime(value, prefs);
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  let clock: string;
  try {
    clock = new Intl.DateTimeFormat("en-GB", {
      timeZone: effectiveTimeZone(prefs),
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(date);
  } catch {
    return relativeAgo(value, prefs);
  }
  return `${clock} · ${relativeAgo(value, prefs)}`;
}
