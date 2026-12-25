import { useEffect, useRef, useState } from "react";

// Motion kit (design: docs/design/ui-design.html, Controls Kit + Magic UI
// selection). JS-driven motion always checks prefers-reduced-motion first;
// CSS-driven motion is neutralized by the reduced-motion block in index.css.

export function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Number Ticker: count from the previous value (0 on mount) to `value`. */
export function useNumberTicker(value: number, duration = 650): number {
  const [display, setDisplay] = useState(0);
  const fromRef = useRef(0);
  useEffect(() => {
    const from = fromRef.current;
    if (prefersReducedMotion() || from === value) {
      fromRef.current = value;
      setDisplay(value);
      return;
    }
    let raf = 0;
    let start: number | null = null;
    const step = (ts: number) => {
      if (start === null) start = ts;
      const p = Math.min(1, (ts - start) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      const current = Math.round(from + (value - from) * eased);
      fromRef.current = current;
      setDisplay(current);
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, duration]);
  return display;
}

const TIP_SELECTOR = ".icon-btn[title], .switch[title], .mini-btn[title]";

/**
 * Tooltip (self-built kit): 420ms hover delay (320ms on focus), grows from
 * the anchor, flips above when there is no room below, and suppresses the
 * native `title` popup while shown. Fine pointers only.
 */
function installTooltips(): () => void {
  const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)");
  const tip = document.createElement("div");
  tip.id = "kit-tip";
  tip.setAttribute("aria-hidden", "true");
  document.body.appendChild(tip);

  let timer: number | undefined;
  let anchor: HTMLElement | null = null;
  let pending: HTMLElement | null = null;

  const hide = () => {
    window.clearTimeout(timer);
    pending = null;
    tip.classList.remove("show");
    if (anchor?.dataset.kitTip) {
      anchor.setAttribute("title", anchor.dataset.kitTip);
      delete anchor.dataset.kitTip;
    }
    anchor = null;
  };

  const show = (el: HTMLElement) => {
    if (!el.isConnected) return;
    const text = el.dataset.kitTip || el.getAttribute("title");
    if (!text) return;
    if (!el.dataset.kitTip) {
      el.dataset.kitTip = text;
      el.removeAttribute("title");
    }
    anchor = el;
    tip.textContent = text;
    tip.classList.remove("above", "show");
    const rect = el.getBoundingClientRect();
    tip.style.left = "0px";
    tip.style.top = "0px";
    const tw = tip.offsetWidth;
    const th = tip.offsetHeight;
    const left = Math.max(8, Math.min(rect.left + rect.width / 2 - tw / 2, window.innerWidth - tw - 8));
    const above = rect.bottom + th + 12 > window.innerHeight && rect.top - th - 8 > 0;
    tip.style.left = `${left}px`;
    tip.style.top = `${above ? rect.top - th - 8 : rect.bottom + 8}px`;
    tip.classList.toggle("above", above);
    requestAnimationFrame(() => tip.classList.add("show"));
  };

  const queue = (el: HTMLElement, delay: number) => {
    if (el === anchor || el === pending) return;
    hide();
    pending = el;
    timer = window.setTimeout(() => {
      pending = null;
      show(el);
    }, delay);
  };

  const onMouseOver = (event: MouseEvent) => {
    if (!finePointer.matches) return;
    const el = (event.target as HTMLElement).closest<HTMLElement>(TIP_SELECTOR);
    if (el) queue(el, 420);
  };
  const onMouseOut = (event: MouseEvent) => {
    const related = event.relatedTarget as Node | null;
    if (anchor && !(related && anchor.contains(related))) hide();
    else if (pending && !(related && pending.contains(related))) hide();
  };
  const onFocusIn = (event: FocusEvent) => {
    if (!finePointer.matches) return;
    const el = (event.target as HTMLElement).closest?.<HTMLElement>(TIP_SELECTOR);
    if (el) queue(el, 320);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") hide();
  };

  document.addEventListener("mouseover", onMouseOver);
  document.addEventListener("mouseout", onMouseOut);
  document.addEventListener("focusin", onFocusIn);
  document.addEventListener("focusout", hide);
  document.addEventListener("mousedown", hide, { passive: true });
  document.addEventListener("scroll", hide, { passive: true, capture: true });
  document.addEventListener("keydown", onKeyDown);
  return () => {
    hide();
    tip.remove();
    document.removeEventListener("mouseover", onMouseOver);
    document.removeEventListener("mouseout", onMouseOut);
    document.removeEventListener("focusin", onFocusIn);
    document.removeEventListener("focusout", hide);
    document.removeEventListener("mousedown", hide);
    document.removeEventListener("scroll", hide, { capture: true });
    document.removeEventListener("keydown", onKeyDown);
  };
}

let installed = false;

/** Install the delegated motion kit once; returns a cleanup function. */
export function installMotionKit(): () => void {
  if (installed) return () => {};
  installed = true;
  const cleanups = [installTooltips()];
  return () => {
    installed = false;
    cleanups.forEach((cleanup) => cleanup());
  };
}
