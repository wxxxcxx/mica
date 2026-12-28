import { useState, type ReactNode } from "react";
import { useReducedMotion } from "motion/react";
import { cn } from "@/lib/utils";
import { BlurFade } from "@/components/ui/blur-fade";

/**
 * Main-content enter transition (design `.view-in` / `ed-swap`): the
 * official Magic UI BlurFade replays whenever the parent changes this
 * component's `key` (view switch, note switch, settings open, files
 * drill-down). Enter-only, matching the design keyframes — the outgoing
 * view unmounts immediately, so navigation and editor flush ordering
 * are unchanged.
 *
 * `h-full` keeps the height chain intact for views sized against the
 * scroller (`.editor-view`, `.search-page`, `.settings-layout`).
 * Content-flow views pass `min-h-full` instead (files): a fixed-height
 * wrapper forces the long list to scroll as overflow spilling out of
 * a viewport-tall, filter-bearing box, which mobile compositors can
 * clip or fail to hit-test below the wrapper's own bounds; growing
 * with the content keeps the list inside the scroller's normal flow.
 *
 * Once the enter animation settles, the `main-transition-settled`
 * class removes the filter for real: motion cannot interpolate
 * `blur(0px)` to `none`, so the variant switch alone left a lingering
 * `filter: blur(0px)` inline. That made this wrapper the containing
 * block for `position: fixed` descendants (editor selection toolbar,
 * completion/slash menus, mobile editor toolbar) and kept a
 * compositing layer over the whole list. The class does not remount
 * children, so editor focus/state survive.
 */
export function MainTransition({
  children,
  className = "h-full",
  animate = true,
}: {
  children: ReactNode;
  className?: string;
  animate?: boolean;
}) {
  const reducedMotion = useReducedMotion();
  const [settled, setSettled] = useState(false);
  // The editor opts out: locally cached note data placeholders the
  // page immediately, and a whole-page fade from transparent would
  // hide exactly that data on entry/switch. Only the body fades.
  if (!animate) return <div className={className}>{children}</div>;
  return (
    <BlurFade
      className={cn(className, settled && "main-transition-settled [filter:none]!")}
      duration={reducedMotion ? 0 : 0.36}
      offset={reducedMotion ? 0 : 6}
      blur={reducedMotion ? "0px" : "6px"}
      // The official variant type only declares `y`, but the component
      // passes variants straight to motion (see its getFilter helper),
      // so opacity/filter ride along at runtime.
      variant={
        settled
          ? ({
              hidden: { y: 0, opacity: 1, filter: "none" },
              visible: { y: 0, opacity: 1, filter: "none" },
            } as { hidden: { y: number }; visible: { y: number } })
          : undefined
      }
      onAnimationComplete={() => {
        if (!settled) setSettled(true);
      }}
    >
      {children}
    </BlurFade>
  );
}
