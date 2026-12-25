// Built-in cover presets and emoji categories for page icon / folder icon pickers.
// A preset cover is stored in frontmatter as `preset:<id>`; rendering is pure CSS,
// so presets work offline and add no files to the vault.

export interface CoverPreset {
  id: string;
  zh: string;
  en: string;
  background: string;
}

export const COVER_PRESETS: CoverPreset[] = [
  { id: "mica", zh: "云母", en: "Mica", background: "radial-gradient(560px 220px at 18% -40%, #f6d365, transparent 65%), radial-gradient(520px 240px at 82% -50%, #fda085, transparent 65%), linear-gradient(120deg, #fdf6e3, #f7e7b4)" },
  { id: "dawn", zh: "黎明", en: "Dawn", background: "linear-gradient(120deg, #ff9a9e, #fecfef 55%, #a18cd1)" },
  { id: "ocean", zh: "海洋", en: "Ocean", background: "linear-gradient(120deg, #0f4c81, #1b9aaa 60%, #a8e6cf)" },
  { id: "forest", zh: "森林", en: "Forest", background: "linear-gradient(120deg, #134e5e, #71b280 70%, #d4fc79)" },
  { id: "sunset", zh: "落日", en: "Sunset", background: "linear-gradient(120deg, #f83600, #f9d423)" },
  { id: "lavender", zh: "薰衣草", en: "Lavender", background: "linear-gradient(120deg, #667eea, #764ba2)" },
  { id: "sakura", zh: "樱花", en: "Sakura", background: "linear-gradient(120deg, #ffdde1, #ee9ca7)" },
  { id: "mint", zh: "薄荷", en: "Mint", background: "linear-gradient(120deg, #a8ff78, #78ffd6)" },
  { id: "peach", zh: "蜜桃", en: "Peach", background: "linear-gradient(120deg, #ffecd2, #fcb69f)" },
  { id: "night", zh: "夜空", en: "Night", background: "radial-gradient(420px 200px at 78% -30%, #4a6fa5, transparent 65%), linear-gradient(120deg, #0f2027, #203a43 60%, #2c5364)" },
  { id: "stone", zh: "岩石灰", en: "Stone", background: "linear-gradient(120deg, #8e9eab, #eef2f3)" },
  { id: "aurora", zh: "极光", en: "Aurora", background: "radial-gradient(520px 240px at 20% -40%, #43e97b, transparent 65%), radial-gradient(520px 240px at 85% -50%, #38f9d7, transparent 65%), linear-gradient(120deg, #0b3d5c, #14532d)" },
];

export function coverPresetOf(value: string): CoverPreset | null {
  const trimmed = value.trim();
  if (!trimmed.startsWith("preset:")) return null;
  const id = trimmed.slice("preset:".length);
  return COVER_PRESETS.find((preset) => preset.id === id) ?? null;
}

export interface EmojiCategory {
  zh: string;
  en: string;
  emojis: string[];
}

export const EMOJI_CATEGORIES: EmojiCategory[] = [
  { zh: "常用", en: "Common", emojis: ["📝", "📄", "📌", "⭐", "💡", "🚀", "🔥", "✅", "📚", "🗂️", "📁", "🔖", "🎯", "💭", "🧠", "⚡", "🌟", "❤️", "👍", "🎉"] },
  { zh: "自然", en: "Nature", emojis: ["🌱", "🌿", "🍃", "🌸", "🌻", "🌲", "🍂", "🌊", "☀️", "🌙", "⭐", "☁️", "❄️", "🌈", "🪨", "💎", "🔮", "🌍", "🦋", "🐱"] },
  { zh: "生活", en: "Life", emojis: ["☕", "🍵", "🍜", "🍰", "🏠", "✈️", "🚗", "🎵", "🎬", "📷", "🎨", "✏️", "📖", "💰", "🏃", "🧘", "🎮", "⚽", "🎸", "🛒"] },
  { zh: "工作", en: "Work", emojis: ["💻", "🖥️", "📱", "🔧", "⚙️", "📊", "📈", "🗓️", "📧", "🔍", "🧪", "🏗️", "📐", "🔐", "🤖", "🧩", "📦", "🛠️", "📋", "🎓"] },
  { zh: "符号", en: "Symbols", emojis: ["🔴", "🟠", "🟡", "🟢", "🔵", "🟣", "⚫", "⚪", "🔺", "🔷", "💠", "♻️", "⚠️", "❓", "❗", "➕", "✔️", "✖️", "🔄", "⏰"] },
];

export const ALL_EMOJIS: string[] = EMOJI_CATEGORIES.flatMap((category) => category.emojis);

export function randomEmoji(): string {
  return ALL_EMOJIS[Math.floor(Math.random() * ALL_EMOJIS.length)];
}

export function randomCoverPreset(): CoverPreset {
  return COVER_PRESETS[Math.floor(Math.random() * COVER_PRESETS.length)];
}
