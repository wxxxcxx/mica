// Scroll chrome: ProgressiveBlur edges and the editor scroll
// progress ratio, driven by whichever element actually scrolls.
// Extracted verbatim from the app layout.
import { useCallback, useEffect, useRef, useState } from "react";
import { useMotionValue } from "motion/react";
import type { ViewName } from "@/components/Sidebar";

export type UseScrollChromeOptions = {
  view: ViewName;
};

export function useScrollChrome(options: UseScrollChromeOptions) {
  const { view } = options;
  const mainRef = useRef<HTMLElement>(null);
  const pblurTopRef = useRef<HTMLDivElement>(null);
  const pblurBotRef = useRef<HTMLDivElement>(null);
  // Editor scroll progress: the app scrolls inner containers, not the
  // window the official ScrollProgress reads by default, so feed it
  // the ratio measured from the actual scroller (updateScrollChrome).
  const scrollProgress = useMotionValue(0);
  const [showScrollProgress, setShowScrollProgress] = useState(false);
  const showScrollProgressRef = useRef(false);

  // ProgressiveBlur edges + editor ScrollProgress, driven by whichever
  // element actually scrolls (main, or the editor's inner scroller).
  const updateScrollChrome = useCallback(
    (scroller: HTMLElement | null) => {
      const top = pblurTopRef.current;
      const bot = pblurBotRef.current;
      if (!scroller) {
        top?.classList.remove("on");
        bot?.classList.remove("on");
        scrollProgress.set(0);
        if (showScrollProgressRef.current) {
          showScrollProgressRef.current = false;
          setShowScrollProgress(false);
        }
        return;
      }
      const max = scroller.scrollHeight - scroller.clientHeight;
      top?.classList.toggle("on", scroller.scrollTop > 6);
      bot?.classList.toggle("on", max > 6 && scroller.scrollTop < max - 6);
      const show = view === "editor" && max > 40;
      scrollProgress.set(show ? Math.min(1, scroller.scrollTop / max) : 0);
      if (showScrollProgressRef.current !== show) {
        showScrollProgressRef.current = show;
        setShowScrollProgress(show);
      }
    },
    [view, scrollProgress],
  );

  // Recompute edge blur on view change, resize, and content growth
  // (notes load after first paint; scroll events alone left the bottom
  // blur dark until the user scrolled).
  useEffect(() => {
    let raf = 0;
    const recompute = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const main = mainRef.current;
        const scroller =
          view === "editor" ? main?.querySelector<HTMLElement>(".editor-scroll") ?? main : main;
        updateScrollChrome(scroller ?? null);
      });
    };
    recompute();
    const main = mainRef.current;
    if (!main) return () => cancelAnimationFrame(raf);
    const resize = new ResizeObserver(recompute);
    resize.observe(main);
    const mutation = new MutationObserver(recompute);
    mutation.observe(main, { childList: true, subtree: true });
    window.addEventListener("resize", recompute);
    return () => {
      cancelAnimationFrame(raf);
      resize.disconnect();
      mutation.disconnect();
      window.removeEventListener("resize", recompute);
    };
  }, [view, updateScrollChrome]);

  return {
    mainRef,
    pblurTopRef,
    pblurBotRef,
    scrollProgress,
    showScrollProgress,
    updateScrollChrome,
  };
}
