import { useState } from "react";
import { Dices, Trash2 } from "lucide-react";
import type { Lang } from "@/lib/i18n";
import { tr } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { EMOJI_CATEGORIES, randomEmoji } from "@/lib/presets";

/** Shared emoji picker: category tabs, grid, random, custom text, remove. */
export function EmojiPicker({
  lang,
  value,
  onPick,
  onRemove,
}: {
  lang: Lang;
  value: string;
  onPick: (emoji: string) => void;
  onRemove?: () => void;
}) {
  const [category, setCategory] = useState(0);
  const [custom, setCustom] = useState("");
  const active = EMOJI_CATEGORIES[category] ?? EMOJI_CATEGORIES[0];
  return (
    <div className="emoji-picker">
      <div className="emoji-picker-tabs" role="tablist" aria-label={tr(lang, "图标分类", "Icon categories")}>
        {EMOJI_CATEGORIES.map((item, index) => (
          <button
            key={item.en}
            type="button"
            role="tab"
            aria-selected={index === category}
            className={cn("emoji-picker-tab", index === category && "active")}
            onClick={() => setCategory(index)}
          >
            {tr(lang, item.zh, item.en)}
          </button>
        ))}
        <button
          type="button"
          className="emoji-picker-tab emoji-picker-random"
          title={tr(lang, "随机", "Random")}
          aria-label={tr(lang, "随机图标", "Random icon")}
          onClick={() => onPick(randomEmoji())}
        >
          <Dices className="size-3.5" />
        </button>
      </div>
      <div className="emoji-picker-grid">
        {active.emojis.map((emoji) => (
          <button
            key={emoji}
            type="button"
            className={cn("emoji-picker-item", value === emoji && "active")}
            aria-label={emoji}
            onClick={() => onPick(emoji)}
          >
            {emoji}
          </button>
        ))}
      </div>
      <div className="emoji-picker-foot">
        <input
          className="emoji-picker-custom"
          value={custom}
          maxLength={16}
          placeholder={tr(lang, "自定义 emoji 或短文本", "Custom emoji or short text")}
          aria-label={tr(lang, "自定义图标", "Custom icon")}
          onChange={(event) => setCustom(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && custom.trim()) {
              event.preventDefault();
              onPick(custom.trim());
            }
          }}
        />
        {onRemove && value && (
          <button type="button" className="btn btn-ghost btn-xs" onClick={onRemove}>
            <Trash2 className="size-3.5" />
            {tr(lang, "移除", "Remove")}
          </button>
        )}
      </div>
    </div>
  );
}
