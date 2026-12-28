import { useState } from "react";
import { Dices, Trash2 } from "lucide-react";
import { useTranslation } from "@/app/preferences";
import { cn } from "@/lib/utils";
import { EMOJI_CATEGORIES, randomEmoji } from "@/lib/presets";
import { Button } from "@/components/ui/button";

/** Shared emoji picker: category tabs, grid, random, custom text, remove. */
export function EmojiPicker({
  value,
  onPick,
  onRemove,
}: {
  value: string;
  onPick: (emoji: string) => void;
  onRemove?: () => void;
}) {
  const { t } = useTranslation();
  const [category, setCategory] = useState(0);
  const [custom, setCustom] = useState("");
  const active = EMOJI_CATEGORIES[category] ?? EMOJI_CATEGORIES[0];
  return (
    <div className="emoji-picker">
      <div className="emoji-picker-tabs" role="tablist" aria-label={t("图标分类", "Icon categories")}>
        {EMOJI_CATEGORIES.map((item, index) => (
          <button
            key={item.en}
            type="button"
            role="tab"
            aria-selected={index === category}
            className={cn("emoji-picker-tab", index === category && "active")}
            onClick={() => setCategory(index)}
          >
            {t(item.zh, item.en)}
          </button>
        ))}
        <button
          type="button"
          className="emoji-picker-tab emoji-picker-random"
          title={t("随机", "Random")}
          aria-label={t("随机图标", "Random icon")}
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
          placeholder={t("自定义 emoji 或短文本", "Custom emoji or short text")}
          aria-label={t("自定义图标", "Custom icon")}
          onChange={(event) => setCustom(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && custom.trim()) {
              event.preventDefault();
              onPick(custom.trim());
            }
          }}
        />
        {onRemove && value && (
          <Button variant="ghost" type="button" className="btn btn-ghost btn-xs h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto hover:bg-[var(--sidebar-hover)] [&.active]:bg-[var(--sidebar-hover)] h-[27px] px-2 text-xs" onClick={onRemove}>
            <Trash2 className="size-3.5" />
            {t("移除", "Remove")}
          </Button>
        )}
      </div>
    </div>
  );
}
