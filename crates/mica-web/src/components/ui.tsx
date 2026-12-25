import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import { prefersReducedMotion } from "@/lib/motion";

export function IconButton({
  title,
  onClick,
  children,
  active,
  className,
  disabled,
}: {
  title: string;
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  children: ReactNode;
  active?: boolean;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className={cn("icon-btn", active && "on", className)}
      title={title}
      aria-label={title}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  );
}

export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={cn("switch", checked && "on")}
      onClick={() => !disabled && onChange(!checked)}
    >
      <span className="switch-thumb" />
    </button>
  );
}

/**
 * Animated Tabs sliding indicator: render as the first child of a
 * .seg-control / .rp-tabs container; it measures the active button and
 * springs to it (CSS transition on transform/width/height). The first
 * measure lands without a transition so there is no slide-in on mount.
 */
export function SlidingThumb({ deps }: { deps: unknown[] }) {
  const ref = useRef<HTMLSpanElement>(null);
  const readyRef = useRef(false);
  useLayoutEffect(() => {
    const thumb = ref.current;
    const parent = thumb?.parentElement;
    if (!thumb || !parent) return;
    const measure = () => {
      const btn = parent.querySelector<HTMLElement>(":scope > button.active:not(.rp-close)");
      if (!btn || !btn.offsetWidth) {
        thumb.style.opacity = "0";
        return;
      }
      parent.classList.add("kit-on");
      thumb.style.opacity = "1";
      thumb.style.width = `${btn.offsetWidth}px`;
      thumb.style.height = `${btn.offsetHeight}px`;
      thumb.style.transform = `translate(${btn.offsetLeft}px, ${btn.offsetTop}px)`;
      if (!readyRef.current) {
        readyRef.current = true;
        requestAnimationFrame(() => parent.classList.add("kit-ready"));
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(parent);
    parent.querySelectorAll("button").forEach((btn) => observer.observe(btn));
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return <span ref={ref} className="kit-thumb" aria-hidden="true" />;
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  disabled = false,
  className,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (next: T) => void;
  label: string;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("seg-control", className)} role="group" aria-label={label}>
      <SlidingThumb deps={[value, options.length, disabled]} />
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className={cn(value === option.value && "active")}
          aria-pressed={value === option.value}
          disabled={disabled}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function Modal({
  title,
  subtitle,
  open,
  onClose,
  children,
  footer,
  wide,
}: {
  title: string;
  subtitle?: string;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="modal-overlay" role="dialog" aria-modal="true" onMouseDown={onClose}>
      <div className={cn("modal", wide && "wide")} onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <h2>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <IconButton title="Close" onClick={onClose}>
            <X className="size-4" />
          </IconButton>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

export function ConfirmModal({
  open,
  title,
  message,
  confirmLabel,
  danger,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Modal
      open={open}
      title={title}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-outline" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className={cn("btn", danger ? "btn-danger" : "btn-primary")}
            onClick={() => {
              onConfirm();
              onClose();
            }}
          >
            {confirmLabel}
          </button>
        </>
      }
    >
      <p className="text-sm text-[var(--muted-foreground)]">{message}</p>
    </Modal>
  );
}

export type ToastMessage = { id: number; text: string; tone?: "info" | "error" | "success" };

export function Toasts({ items, onDismiss }: { items: ToastMessage[]; onDismiss: (id: number) => void }) {
  return createPortal(
    <div className="toasts" aria-live="polite">
      {items.map((item) => (
        <div key={item.id} className={cn("toast", item.tone === "error" && "error", item.tone === "success" && "success")}>
          <span>{item.text}</span>
          <button type="button" onClick={() => onDismiss(item.id)} aria-label="Dismiss">
            <X className="size-3" />
          </button>
        </div>
      ))}
    </div>,
    document.body,
  );
}

/** Portal to <body>: fixed layers escape transformed/filtered ancestors. */
export function BodyPortal({ children }: { children: ReactNode }) {
  return createPortal(children, document.body);
}

/**
 * Anchored floating panel, portalled to <body> so no ancestor can clip it:
 * scroll containers (overflow), height-animation wrappers, glass chrome
 * (backdrop-filter stacking contexts), transformed drawers and masks all
 * stop applying. Position is computed from the anchor's parent element,
 * flips above/below when the preferred side lacks room, clamps inside the
 * viewport, and follows the anchor on scroll/resize. Closes via onClose
 * when the anchor scrolls fully out of view.
 */
export function AnchoredPortal({
  open = true,
  placement = "below",
  align = "end",
  gap = 6,
  alignOffset = 0,
  className,
  role,
  ariaLabel,
  onAnchorLost,
  children,
}: {
  open?: boolean;
  placement?: "below" | "above";
  align?: "start" | "end" | "stretch";
  gap?: number;
  alignOffset?: number;
  className?: string;
  role?: string;
  ariaLabel?: string;
  onAnchorLost?: () => void;
  children: ReactNode;
}) {
  const anchorRef = useRef<HTMLSpanElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; width?: number; side: "below" | "above" } | null>(null);
  const lostRef = useRef(onAnchorLost);
  lostRef.current = onAnchorLost;

  const measure = useCallback(() => {
    const anchor = anchorRef.current?.parentElement;
    const panel = panelRef.current;
    if (!anchor || !panel) return;
    const rect = anchor.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return; // anchor hidden; keep last position
    if (rect.bottom < 0 || rect.top > window.innerHeight) {
      lostRef.current?.();
      return;
    }
    const margin = 8;
    const width = align === "stretch" ? Math.max(0, rect.width - margin) : panel.offsetWidth;
    const height = panel.offsetHeight;
    let side = placement;
    const belowRoom = window.innerHeight - rect.bottom - gap - margin;
    const aboveRoom = rect.top - gap - margin;
    if (side === "below" && height > belowRoom && aboveRoom > belowRoom) side = "above";
    if (side === "above" && height > aboveRoom && belowRoom > aboveRoom) side = "below";
    const rawTop = side === "below" ? rect.bottom + gap : rect.top - gap - height;
    const top = Math.max(margin, Math.min(rawTop, window.innerHeight - height - margin));
    const rawLeft =
      align === "stretch"
        ? rect.left + margin / 2
        : align === "end"
          ? rect.right - width + alignOffset
          : rect.left + alignOffset;
    const left = Math.max(margin, Math.min(rawLeft, window.innerWidth - width - margin));
    setPos((prev) =>
      prev && prev.left === left && prev.top === top && prev.side === side && prev.width === (align === "stretch" ? width : undefined)
        ? prev
        : { left, top, width: align === "stretch" ? width : undefined, side },
    );
  }, [placement, align, gap, alignOffset]);

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    measure();
    const panel = panelRef.current;
    const observer = panel ? new ResizeObserver(measure) : null;
    if (panel && observer) observer.observe(panel);
    window.addEventListener("scroll", measure, true);
    window.addEventListener("resize", measure);
    const viewport = window.visualViewport;
    viewport?.addEventListener("resize", measure);
    viewport?.addEventListener("scroll", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("scroll", measure, true);
      window.removeEventListener("resize", measure);
      viewport?.removeEventListener("resize", measure);
      viewport?.removeEventListener("scroll", measure);
    };
  }, [open, measure]);

  return (
    <>
      <span ref={anchorRef} className={cn("floating-anchor", open && "floating-anchor-open")} aria-hidden="true" />
      {open &&
        createPortal(
          <div
            ref={panelRef}
            className={cn("floating-portal", className)}
            role={role}
            aria-label={ariaLabel}
            data-placement={pos?.side ?? placement}
            style={{
              left: pos?.left ?? 0,
              top: pos?.top ?? 0,
              width: pos?.width,
              visibility: pos ? "visible" : "hidden",
            }}
          >
            {children}
          </div>,
          document.body,
        )}
    </>
  );
}

export function Dropdown({
  open,
  onClose,
  children,
  className,
}: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  className?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (target?.closest?.(".floating-portal, [data-dropdown-trigger]")) return;
      onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("mousedown", onPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);
  const upward = className?.includes("user-menu");
  return (
    <AnchoredPortal
      open={open}
      placement={upward ? "above" : "below"}
      align={upward ? "stretch" : "end"}
      gap={upward ? 6 : 4}
      className={cn("dropdown", className)}
      role="menu"
      onAnchorLost={onClose}
    >
      {children}
    </AnchoredPortal>
  );
}

export function useDebounced<T>(value: T, delay = 220): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

/** Lens: hover zoom on images; the zoom center follows the pointer. */
export function Lens({
  src,
  alt,
  className,
  imgClassName,
}: {
  src: string;
  alt: string;
  className?: string;
  imgClassName?: string;
}) {
  const imgRef = useRef<HTMLImageElement>(null);
  return (
    <span
      className={cn("lens", className)}
      onPointerMove={(event) => {
        const img = imgRef.current;
        if (!img || prefersReducedMotion()) return;
        const rect = event.currentTarget.getBoundingClientRect();
        img.style.transformOrigin = `${((event.clientX - rect.left) / rect.width) * 100}% ${((event.clientY - rect.top) / rect.height) * 100}%`;
      }}
    >
      <img ref={imgRef} src={src} alt={alt} loading="lazy" className={imgClassName} />
    </span>
  );
}
