import { useRef, useState } from "react";
import { Inbox } from "lucide-react";
import { RippleButton } from "./ui/ripple-button";
import { useTranslation } from "@/app/preferences";
import { cn } from "@/lib/utils";
import "./CaptureBar.scss";

// Full-width capture card shared by Home and Inbox (design .capture):
// white card, brand-gradient focus border, Add to inbox button.
// On mobile the input takes its own row and the button goes
// full-width. Empty submit just focuses the input.
export function CaptureBar({
  className,
  onCapture,
}: {
  className?: string;
  /** Resolve to clear the input; reject to keep the text. */
  onCapture: (text: string) => Promise<void>;
}) {
  const { t } = useTranslation();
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
    <div
      className={cn(
        // Migrated from CaptureBar.scss. The [.home_&] variant keeps
        // Home's wider gap below the card (was `.home .capture-bar`).
        "group mb-[18px] flex w-full items-center gap-2 rounded-xl border border-[var(--border)] bg-card py-1.5 pr-1.5 pl-[15px] shadow-[var(--shadow-sm)] [transition:border-color_.16s,box-shadow_.22s_var(--ease-out),background_.16s] focus-within:border-transparent focus-within:bg-[linear-gradient(var(--card),var(--card))_padding-box,linear-gradient(100deg,var(--brand1),var(--brand2)_55%,var(--brand3))_border-box] focus-within:shadow-[0_0_0_3px_var(--ring),var(--shadow-md)] [.home_&]:mb-[26px] max-[767px]:flex-wrap max-[767px]:p-2.5",
        className,
      )}
    >
      <Inbox
        className="size-[18px] shrink-0 [transition:color_.16s,transform_.2s_var(--ease-spring-soft)] group-focus-within:text-[var(--brand1)] group-focus-within:[transform:scale(1.14)_rotate(-6deg)]"
        aria-hidden="true"
      />
      <input
        className="min-h-9 min-w-0 flex-1 border-0 bg-transparent text-[14.5px] text-foreground outline-none placeholder:text-muted-foreground max-[767px]:basis-[calc(100%-30px)] max-[767px]:text-base"
        ref={inputRef}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void capture();
        }}
        placeholder={t(
          "捕获一个想法、链接标题或待整理摘录…",
          "Capture an idea, a link title, or an excerpt to sort later…",
        )}
        aria-label={t("快速捕获", "Quick capture")}
      />
      <RippleButton
        type="button"
        // Mobile height/flex from batch 1; shell btn utilities (batch 3) are the base.
        className="btn btn-primary ripple-btn h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto bg-primary text-primary-foreground shadow-[var(--shadow-sm)] hover:opacity-[0.88] max-[767px]:h-10! max-[767px]:flex-[1_1_100%]"
        onClick={() => void capture()}
        disabled={capturing}
        aria-busy={capturing || undefined}
      >
        {capturing ? t("加入中…", "Adding…") : t("加入收件箱", "Add to inbox")}
      </RippleButton>
    </div>
  );
}
