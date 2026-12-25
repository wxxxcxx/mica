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

/** Ripple: ink dot injected at the press point (design .kit-ink). */
function installRipple(): () => void {
  const onPointerDown = (event: PointerEvent) => {
    if (prefersReducedMotion() || event.button > 0) return;
    const host = (event.target as HTMLElement).closest<HTMLElement>(
      ".btn, .sync-btn, .chip-btn, button.badge",
    );
    if (!host || (host as HTMLButtonElement).disabled || host.getAttribute("aria-disabled") === "true") return;
    const rect = host.getBoundingClientRect();
    if (!rect.width) return;
    const ink = document.createElement("span");
    ink.className = "kit-ink";
    const size = Math.max(rect.width, rect.height) * 2.2;
    ink.style.width = `${size}px`;
    ink.style.height = `${size}px`;
    ink.style.left = `${event.clientX - rect.left}px`;
    ink.style.top = `${event.clientY - rect.top}px`;
    host.appendChild(ink);
    window.setTimeout(() => ink.remove(), 600);
  };
  document.addEventListener("pointerdown", onPointerDown, { passive: true });
  return () => document.removeEventListener("pointerdown", onPointerDown);
}

/** Magic Card spotlight: pointer position feeds --mx / --my. */
function installSpotlight(): () => void {
  const onPointerMove = (event: PointerEvent) => {
    const host = (event.target as HTMLElement).closest<HTMLElement>(".magic-card, .btn-outline");
    if (!host) return;
    const rect = host.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    host.style.setProperty("--mx", `${((event.clientX - rect.left) / rect.width) * 100}%`);
    host.style.setProperty("--my", `${((event.clientY - rect.top) / rect.height) * 100}%`);
  };
  document.addEventListener("pointermove", onPointerMove, { passive: true });
  return () => document.removeEventListener("pointermove", onPointerMove);
}

/** Range fill: keep --fill in sync so the track can paint its filled part. */
function installRangeFill(): () => void {
  const fill = (input: HTMLInputElement) => {
    const min = parseFloat(input.min || "0");
    const max = parseFloat(input.max || "100");
    const value = parseFloat(input.value || String(min));
    const pct = max > min ? ((value - min) / (max - min)) * 100 : 0;
    input.style.setProperty("--fill", `${pct}%`);
  };
  const enhance = () => document.querySelectorAll<HTMLInputElement>('input[type="range"]').forEach(fill);
  const onInput = (event: Event) => {
    const target = event.target as HTMLElement;
    if (target.matches?.('input[type="range"]')) fill(target as HTMLInputElement);
  };
  let raf = 0;
  const observer = new MutationObserver(() => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      enhance();
    });
  });
  document.addEventListener("input", onInput);
  observer.observe(document.body, { childList: true, subtree: true });
  enhance();
  return () => {
    document.removeEventListener("input", onInput);
    observer.disconnect();
    if (raf) cancelAnimationFrame(raf);
  };
}

let installed = false;

/** Install the delegated motion kit once; returns a cleanup function. */
export function installMotionKit(): () => void {
  if (installed) return () => {};
  installed = true;
  const cleanups = [installTooltips(), installRipple(), installSpotlight(), installRangeFill()];
  return () => {
    installed = false;
    cleanups.forEach((cleanup) => cleanup());
  };
}

/**
 * Animated Theme Toggler: circular reveal from the toggle button via the
 * View Transition API. Falls back to an instant switch when reduced
 * motion is preferred, the API is missing, or there is no anchor.
 */
export function runThemeTransition(anchor: HTMLElement | null | undefined, apply: () => void): void {
  const doc = document as Document & {
    startViewTransition?: (callback: () => void) => { ready: Promise<void> };
  };
  if (prefersReducedMotion() || !doc.startViewTransition || !anchor) {
    apply();
    return;
  }
  const rect = anchor.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
  const transition = doc.startViewTransition(apply);
  transition.ready
    .then(() => {
      document.documentElement.animate(
        {
          clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`],
        },
        {
          duration: 520,
          easing: "cubic-bezier(.22,.61,.36,1)",
          pseudoElement: "::view-transition-new(root)",
        } as KeyframeAnimationOptions,
      );
    })
    .catch(() => {});
}

/** Confetti: one burst, only for clearing the inbox. Reduced motion skips. */
export function confettiBurst(x: number, y: number): void {
  if (prefersReducedMotion()) return;
  const canvas = document.createElement("canvas");
  canvas.className = "confetti-canvas";
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
  document.body.appendChild(canvas);
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    canvas.remove();
    return;
  }
  const colors = ["#7c5cff", "#0ea5b7", "#f59e0b", "#2383e2", "#0f9d7a"];
  const parts = Array.from({ length: 90 }, (_, i) => {
    const angle = Math.random() * Math.PI * 2;
    const velocity = 4 + Math.random() * 7;
    return {
      x,
      y,
      vx: Math.cos(angle) * velocity,
      vy: Math.sin(angle) * velocity - 4,
      s: 4 + Math.random() * 5,
      r: Math.random() * Math.PI,
      vr: (Math.random() - 0.5) * 0.3,
      col: colors[i % colors.length],
      rect: Math.random() < 0.6,
    };
  });
  let start: number | null = null;
  const frame = (ts: number) => {
    if (start === null) start = ts;
    const t = (ts - start) / 1000;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const part of parts) {
      part.vy += 0.22;
      part.vx *= 0.985;
      part.vy *= 0.99;
      part.x += part.vx;
      part.y += part.vy;
      part.r += part.vr;
      ctx.save();
      ctx.translate(part.x, part.y);
      ctx.rotate(part.r);
      ctx.globalAlpha = Math.max(0, 1 - t / 1.5);
      ctx.fillStyle = part.col;
      if (part.rect) ctx.fillRect(-part.s / 2, -part.s / 4, part.s, part.s / 2);
      else {
        ctx.beginPath();
        ctx.arc(0, 0, part.s / 2.4, 0, 7);
        ctx.fill();
      }
      ctx.restore();
    }
    if (t < 1.55) requestAnimationFrame(frame);
    else canvas.remove();
  };
  requestAnimationFrame(frame);
}

export function confettiFromElement(element: HTMLElement | null): void {
  if (!element) {
    confettiBurst(window.innerWidth / 2, window.innerHeight / 3);
    return;
  }
  const rect = element.getBoundingClientRect();
  confettiBurst(rect.left + rect.width / 2, rect.top + Math.min(90, rect.height / 2));
}
