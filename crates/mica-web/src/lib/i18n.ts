import { getLang } from "./prefs";

export type Lang = "en" | "zh";

/** Pure form for helpers/tests that already hold a language value. */
export function tr(lang: Lang, zh: string, en: string): string {
  return lang === "zh" ? zh : en;
}

/** Ambient form: reads the current language at call time. Components
 *  prefer useTranslation() so language switches re-render them. */
export function trCurrent(zh: string, en: string): string {
  return tr(getLang(), zh, en);
}
