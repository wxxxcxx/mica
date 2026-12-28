import { useRef, useState } from "react";
import { Inbox } from "lucide-react";
import { RippleButton } from "./ui/ripple-button";
import type { Lang } from "@/lib/i18n";
import { tr } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import "./CaptureBar.scss";

// Full-width capture card shared by Home and Inbox (design .capture):
// white card, brand-gradient focus border, Add to inbox button.
// On mobile the input takes its own row and the button goes
// full-width. Empty submit just focuses the input.
export function CaptureBar({
  lang,
  className,
  onCapture,
}: {
  lang: Lang;
  className?: string;
  /** Resolve to clear the input; reject to keep the text. */
  onCapture: (text: string) => Promise<void>;
}) {
  const [text, setText] = useState("");
  const [capturing, setCapturing] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  async function capture() {
    const value = text.trim();
    if (!value) {
      inputRef.current?.focus();
      return;
    }
    setCapturing(true);
    try {
      await onCapture(value);
      setText("");
    } catch {
      // Caller surfaces the error; keep the text for retry.
    } finally {
      setCapturing(false);
    }
  }

  return (
    <div className={cn("capture-bar", className)}>
      <Inbox className="size-[18px]" aria-hidden="true" />
      <input
        ref={inputRef}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void capture();
        }}
        placeholder={tr(
          lang,
          "捕获一个想法、链接标题或待整理摘录…",
          "Capture an idea, a link title, or an excerpt to sort later…",
        )}
        aria-label={tr(lang, "快速捕获", "Quick capture")}
      />
      <RippleButton
        type="button"
        className="btn btn-primary ripple-btn"
        onClick={() => void capture()}
        disabled={capturing}
        aria-busy={capturing || undefined}
      >
        {capturing ? tr(lang, "加入中…", "Adding…") : tr(lang, "加入收件箱", "Add to inbox")}
      </RippleButton>
    </div>
  );
}
