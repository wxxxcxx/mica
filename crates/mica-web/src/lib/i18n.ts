export type Lang = "en" | "zh";

export function tr(lang: Lang, zh: string, en: string): string {
  return lang === "zh" ? zh : en;
}
