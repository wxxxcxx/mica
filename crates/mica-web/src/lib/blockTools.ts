// Shared constants/helpers for the Tiptap editor's block tools:
// code-block language list + wrap preference, callout types/styles,
// and remote-URL detection. (The legacy source-fragment transforms
// that used to live here were removed with the legacy editor.)

export const CODE_WRAP_STORAGE_KEY = "mica:code-wrap";

export function loadCodeWrap(): boolean {
  try {
    return localStorage.getItem(CODE_WRAP_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveCodeWrap(wrap: boolean): void {
  try {
    localStorage.setItem(CODE_WRAP_STORAGE_KEY, wrap ? "1" : "0");
  } catch {
    // View preference only; storage failure must not break editing.
  }
}

/** Language ids offered by the code block language picker. */
export const CODE_LANGUAGES: string[] = [
  "text", "bash", "c", "cpp", "csharp", "css", "diff", "dockerfile", "go",
  "graphql", "html", "java", "javascript", "json", "jsx", "kotlin", "lua",
  "markdown", "mermaid", "perl", "php", "powershell", "python", "r", "ruby",
  "rust", "scala", "shell", "sql", "swift", "toml", "tsx", "typescript",
  "vue", "xml", "yaml",
];

export function isRemoteUrl(target: string): boolean {
  return /^(https?:|data:image\/)/i.test(target.trim());
}

export const CALLOUT_TYPES = [
  "note", "info", "tip", "success", "important", "warning", "caution",
  "danger", "quote",
] as const;

export type CalloutType = (typeof CALLOUT_TYPES)[number];

export const CALLOUT_STYLES: Record<string, { icon: string; tone: string; zh: string; en: string }> = {
  note: { icon: "💡", tone: "note", zh: "提示", en: "Note" },
  info: { icon: "ℹ️", tone: "info", zh: "信息", en: "Info" },
  tip: { icon: "✨", tone: "tip", zh: "技巧", en: "Tip" },
  success: { icon: "✅", tone: "tip", zh: "完成", en: "Success" },
  warning: { icon: "⚠️", tone: "warning", zh: "注意", en: "Warning" },
  caution: { icon: "🛑", tone: "danger", zh: "小心", en: "Caution" },
  danger: { icon: "❗", tone: "danger", zh: "危险", en: "Danger" },
  error: { icon: "❗", tone: "danger", zh: "错误", en: "Error" },
  important: { icon: "📌", tone: "important", zh: "重要", en: "Important" },
  quote: { icon: "❝", tone: "quote", zh: "引用", en: "Quote" },
};
