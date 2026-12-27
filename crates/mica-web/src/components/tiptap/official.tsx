// Shared official-component shells for the Tiptap editor UI: shadcn
// Button/Tooltip/Popover/Command (vendored in components/ui) plus a
// Motion entrance. Static state stays plain; motion only reports the
// open/hover/press transition and is disabled under reduced-motion.
import { useEffect, useRef, type ReactNode } from "react";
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

/** A pointer press/release pair counts as a tap (not a scroll drag)
 *  when it stays within a few px; a list scroll fires pointercancel
 *  instead of pointerup, so this only guards slow drags. */
export function isPointerTap(
  down: { x: number; y: number },
  up: { x: number; y: number },
  maxDistance = 12,
): boolean {
  return Math.hypot(up.x - down.x, up.y - down.y) <= maxDistance;
}

/** Pointerup selection and the compatibility click that follows it
 *  must run the command once; a later deliberate re-tap (e.g. after
 *  cancelling the upload picker, which leaves the menu open) still
 *  works once the dedupe window has passed. */
export function shouldRunSelect(
  last: { key: string; time: number } | null,
  key: string,
  now: number,
  windowMs = 700,
): boolean {
  return !last || last.key !== key || now - last.time > windowMs;
}

/**
 * Selection wiring for suggestion items. cmdk's onSelect rides the
 * click event, which never arrives if anything unmounts the menu
 * between pointerdown and click (the mobile slash-menu P0), so a
 * tap selects on pointerup and the trailing click is deduped.
 * Keyboard selection calls `command` directly and is unaffected.
 */
export function usePointerSelect<T>(
  command: (item: T) => void,
  keyOf: (item: T) => string,
) {
  const downRef = useRef<{ x: number; y: number; key: string } | null>(null);
  const lastRef = useRef<{ key: string; time: number } | null>(null);
  const select = (item: T) => {
    const key = keyOf(item);
    const now = Date.now();
    if (!shouldRunSelect(lastRef.current, key, now)) return;
    lastRef.current = { key, time: now };
    command(item);
  };
  const pointerHandlers = (item: T) => ({
    onPointerDown: (event: React.PointerEvent) => {
      downRef.current = { x: event.clientX, y: event.clientY, key: keyOf(item) };
    },
    onPointerUp: (event: React.PointerEvent) => {
      const down = downRef.current;
      downRef.current = null;
      if (
        down &&
        down.key === keyOf(item) &&
        isPointerTap(down, { x: event.clientX, y: event.clientY })
      ) {
        select(item);
      }
    },
    onPointerCancel: () => {
      downRef.current = null;
    },
  });
  return { select, pointerHandlers };
}

/**
 * Suggestion menu shell: the Tiptap suggestion plugin positions the
 * (zero-size) anchor at the caret; the official Popover portals the
 * official Command list next to it. Focus stays in the editor — the
 * plugin forwards Arrow/Enter keys and the caller controls cmdk's
 * selected value — so auto-focus is suppressed on open and close.
 *
 * The plugin's own dismissOnOutsideClick must stay off at every
 * call site: it checks whether the pointerdown target is inside
 * the mounted anchor element, but the menu itself is portalled to
 * <body>, so a tap on a menu item read as "outside" and the menu
 * unmounted before click could select anything. Outside dismissal
 * is handled here instead, against the real popover element.
 */
export function SuggestionShell({
  label,
  value,
  onValueChange,
  onDismiss,
  className,
  children,
}: {
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  /** Exit the suggestion (exitSuggestion with the caller's plugin key). */
  onDismiss?: () => void;
  className?: string;
  children: ReactNode;
}) {
  const contentRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (contentRef.current?.contains(target)) return;
      if (anchorRef.current?.contains(target)) return;
      dismissRef.current?.();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, []);
  return (
    <Popover open>
      <PopoverAnchor asChild>
        <span ref={anchorRef} aria-hidden="true" className="mica-suggestion-anchor" />
      </PopoverAnchor>
      <PopoverContent
        ref={contentRef}
        align="start"
        side="bottom"
        sideOffset={6}
        aria-label={label}
        className={`mica-command-popover ${className ?? ""}`}
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onMouseDown={(event) => event.preventDefault()}
        onPointerDown={(event) => event.preventDefault()}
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
