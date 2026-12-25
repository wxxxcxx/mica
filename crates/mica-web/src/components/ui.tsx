import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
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
  return (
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
    </div>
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
  return (
    <div className="toasts" aria-live="polite">
      {items.map((item) => (
        <div key={item.id} className={cn("toast", item.tone === "error" && "error", item.tone === "success" && "success")}>
          <span>{item.text}</span>
          <button type="button" onClick={() => onDismiss(item.id)} aria-label="Dismiss">
            <X className="size-3" />
          </button>
        </div>
      ))}
    </div>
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
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose();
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
  if (!open) return null;
  return (
    <div ref={ref} className={cn("dropdown", className)} role="menu">
      {children}
    </div>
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
