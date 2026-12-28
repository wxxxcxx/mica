// Positioning for bars that must sit directly above the on-screen
// keyboard (mobile editor toolbar, source-mode symbol bar).
//
// Why not `position: fixed; bottom: <inset>` with
// `inset = innerHeight - visualViewport.height - offsetTop`?
// That formula anchors the bar to the *bottom* of the layout
// viewport, so it is only as accurate as `innerHeight`'s agreement
// with the fixed containing block. On Android Chrome with the
// bottom omnibox shown, the two disagree by roughly the omnibox
// height: the bar floated one browser-chrome strip above the
// keyboard with editable content visible underneath it (real
// device, 2026-12-28). Any transformed/filtered ancestor makes it
// worse by re-anchoring `fixed` to that ancestor's box instead.
//
// Instead the bar is anchored to the *top* of the layout viewport
// (`top: 0`) and translated down so its bottom edge lands exactly
// on the visual viewport's bottom edge
// (`offsetTop + height`, both measured from the layout viewport's
// top-left per the VisualViewport spec). The visual viewport's
// bottom edge is the top of whatever covers the page from below —
// keyboard, bottom omnibox, or nothing — so the bar always hugs
// the keyboard as closely as web content can, in both
// `interactive-widget=resizes-content` (layout viewport shrinks,
// offsetTop ~0) and the default `resizes-visual` / iOS behaviour
// (layout viewport unchanged, visual viewport shrinks and may pan,
// which moves offsetTop). `innerHeight` never enters the math.
//
// Callers must render the bar in a portal to <body>: a transformed
// or filtered ancestor (enter transitions do this) would become
// the containing block and break the top anchor.
import { useEffect, useRef, useState, type RefObject } from "react";

export type VisualViewportMetrics = {
  offsetTop: number;
  height: number;
};

/** Bottom edge of the visual viewport, in layout-viewport coords. */
export function visualViewportBottom(viewport: VisualViewportMetrics): number {
  return viewport.offsetTop + viewport.height;
}

/**
 * translateY for a `top: 0` fixed bar of `barHeight` so its bottom
 * edge sits on the visual viewport's bottom edge, lifted by
 * `closedOffset` when the keyboard is closed (e.g. the symbol bar
 * resting above the mobile tab bar). Never negative: a bar taller
 * than the visible band pins to the top instead of sliding off.
 */
export function keyboardBarTranslateY(
  viewport: VisualViewportMetrics,
  barHeight: number,
  closedOffset: number,
): number {
  return Math.max(0, visualViewportBottom(viewport) - barHeight - closedOffset);
}

/**
 * How far the visual viewport's bottom edge sits above the layout
 * viewport's bottom edge. Only used as a keyboard-open heuristic,
 * never for positioning (see header).
 */
export function bottomInset(innerHeight: number, viewport: VisualViewportMetrics): number {
  return Math.max(0, innerHeight - visualViewportBottom(viewport));
}

/**
 * Keyboard-open detection. The primary signal is the visual
 * viewport shrinking well below the tallest height seen at this
 * width (the no-keyboard baseline): a bottom omnibox alone also
 * produces a bottom inset, so inset alone cannot tell "keyboard
 * open" from "browser chrome visible". A very large inset still
 * counts, for the case where the page loaded with the keyboard
 * already open and no taller baseline was ever observed.
 */
export function isKeyboardOpen(
  viewport: VisualViewportMetrics,
  tallestHeightAtWidth: number,
  innerHeight: number,
): boolean {
  if (tallestHeightAtWidth - viewport.height > 80) return true;
  return bottomInset(innerHeight, viewport) > 160;
}

/**
 * Position a bar synchronously (ref callback, before first paint)
 * so it never flashes at the CSS fallback position for a frame
 * when it mounts with the keyboard already open. The hook takes
 * over from the next visual-viewport event.
 */
export function positionKeyboardBarNow(bar: HTMLElement | null, closedOffset: number): void {
  if (!bar) return;
  const viewport = window.visualViewport;
  const metrics: VisualViewportMetrics = viewport
    ? { offsetTop: viewport.offsetTop, height: viewport.height }
    : { offsetTop: 0, height: window.innerHeight };
  bar.style.transform = `translate3d(0, ${keyboardBarTranslateY(metrics, bar.offsetHeight, closedOffset)}px, 0)`;
}

export type KeyboardBarOptions = {
  /** Lift above the visual-viewport bottom while the keyboard is
   *  closed (symbol bar above the tab bar); 0 for the editor bar,
   *  which replaces the tab bar while editing. */
  closedOffset?: number;
  /** Bar height changed (link row opened, safe-area padding
   *  dropped): the caller may need to re-check caret visibility. */
  onHeightChange?: () => void;
};

/**
 * Keep the referenced fixed bar glued to the visual viewport's
 * bottom edge. Writes `transform` directly on the element inside a
 * rAF (visual-viewport scroll fires at pan frequency; a React
 * re-render per event would thrash), and only surfaces the
 * keyboard-open boolean through state, for safe-area padding.
 * Listeners stay attached while the component is mounted even if
 * the bar itself is not rendered (editor not focused), so the
 * no-keyboard baseline height is observed before the keyboard
 * first opens.
 */
export function useKeyboardBar(
  barRef: RefObject<HTMLElement | null>,
  options: KeyboardBarOptions = {},
): boolean {
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    const viewport = window.visualViewport;
    let raf = 0;
    let tallestHeight = 0;
    let tallestWidth = 0;
    let lastBarHeight = -1;

    const update = () => {
      raf = 0;
      const metrics: VisualViewportMetrics = viewport
        ? { offsetTop: viewport.offsetTop, height: viewport.height }
        : { offsetTop: 0, height: window.innerHeight };
      // Baseline is per width: rotation changes both dimensions,
      // and a landscape height must not read as "keyboard open"
      // against a portrait baseline (or vice versa).
      if (window.innerWidth !== tallestWidth) {
        tallestWidth = window.innerWidth;
        tallestHeight = metrics.height;
      } else if (metrics.height > tallestHeight) {
        tallestHeight = metrics.height;
      }
      const open = isKeyboardOpen(metrics, tallestHeight, window.innerHeight);
      setKeyboardOpen((previous) => (previous === open ? previous : open));
      const bar = barRef.current;
      if (!bar) return;
      const barHeight = bar.offsetHeight;
      const closedOffset = open ? 0 : (optionsRef.current.closedOffset ?? 0);
      bar.style.transform = `translate3d(0, ${keyboardBarTranslateY(metrics, barHeight, closedOffset)}px, 0)`;
      if (barHeight !== lastBarHeight) {
        const firstMeasure = lastBarHeight < 0;
        lastBarHeight = barHeight;
        if (!firstMeasure) optionsRef.current.onHeightChange?.();
      }
    };
    const schedule = () => {
      if (!raf) raf = window.requestAnimationFrame(update);
    };

    update();
    viewport?.addEventListener("resize", schedule);
    viewport?.addEventListener("scroll", schedule);
    window.addEventListener("resize", schedule);
    window.addEventListener("orientationchange", schedule);
    // The bar mounts/unmounts with editor focus and grows with the
    // link row; observe whichever element the ref currently holds.
    // A MutationObserver on body catches the portal mount, since
    // the ref change itself does not re-run this effect.
    let resizeObserver: ResizeObserver | null = null;
    let observed: HTMLElement | null = null;
    const observeBar = () => {
      const bar = barRef.current;
      if (bar === observed) return;
      resizeObserver?.disconnect();
      observed = bar;
      if (bar && typeof ResizeObserver !== "undefined") {
        resizeObserver = new ResizeObserver(schedule);
        resizeObserver.observe(bar);
      }
      schedule();
    };
    const mutationObserver = new MutationObserver(observeBar);
    mutationObserver.observe(document.body, { childList: true });
    observeBar();

    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      viewport?.removeEventListener("resize", schedule);
      viewport?.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("orientationchange", schedule);
      resizeObserver?.disconnect();
      mutationObserver.disconnect();
    };
  }, [barRef]);

  return keyboardOpen;
}
