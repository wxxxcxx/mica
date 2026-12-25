// Shared official-component shells for the Tiptap editor UI: shadcn
// Button/Tooltip/Popover/Command (vendored in components/ui) plus a
// Motion entrance. Static state stays plain; motion only reports the
// open/hover/press transition and is disabled under reduced-motion.
import type { ReactNode } from "react";
import { motion, useReducedMotion } from "motion/react";
import { Button } from "../ui/button";
import { Command } from "../ui/command";
import { Popover, PopoverAnchor, PopoverContent } from "../ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";

/** Entrance for floating editor menus: a short rise + fade, no layout
 *  impact (transform/opacity only, so block size never changes). */
export function MotionIn({ children, className }: { children: ReactNode; className?: string }) {
  const reduced = useReducedMotion();
  return (
    <motion.div
      className={className}
      initial={reduced ? false : { opacity: 0, y: 4, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={reduced ? { duration: 0 } : { type: "spring", stiffness: 550, damping: 34, mass: 0.7 }}
      style={{ transformOrigin: "top left" }}
    >
      {children}
    </motion.div>
  );
}

/** Icon Button (official) with an official Tooltip instead of `title`. */
export function TipButton({
  label,
  side = "top",
  className,
  children,
  ...props
}: {
  label: string;
  side?: "top" | "bottom" | "left" | "right";
} & React.ComponentProps<typeof Button>) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          className={className}
          {...props}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side={side} sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * Suggestion menu shell: the Tiptap suggestion plugin positions the
 * (zero-size) anchor at the caret; the official Popover portals the
 * official Command list next to it. Focus stays in the editor — the
 * plugin forwards Arrow/Enter keys and the caller controls cmdk's
 * selected value — so auto-focus is suppressed on open and close.
 */
export function SuggestionShell({
  label,
  value,
  onValueChange,
  className,
  children,
}: {
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Popover open>
      <PopoverAnchor asChild>
        <span aria-hidden="true" className="mica-suggestion-anchor" />
      </PopoverAnchor>
      <PopoverContent
        align="start"
        side="bottom"
        sideOffset={6}
        aria-label={label}
        className={`mica-command-popover ${className ?? ""}`}
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onMouseDown={(event) => event.preventDefault()}
      >
        <MotionIn>
          <Command
            shouldFilter={false}
            value={value}
            onValueChange={onValueChange}
            label={label}
            className="mica-command"
          >
            {children}
          </Command>
        </MotionIn>
      </PopoverContent>
    </Popover>
  );
}
