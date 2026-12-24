import type { Prefs } from "./prefs";

export function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function effectiveTimeZone(prefs: Prefs): string {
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

export function relativeAgo(value: string | null | undefined, prefs: Prefs): string {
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
