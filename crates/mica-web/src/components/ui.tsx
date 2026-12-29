import {
  Children,
  cloneElement,
  isValidElement,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useReducedMotion } from "motion/react";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/app/preferences";
import { Lens as MagicLens } from "@/components/ui/lens";
import { Switch as ShadcnSwitch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Check, ChevronsUpDown } from "lucide-react";
import { Button } from "@/components/ui/button";

// Adapter layer over the official Magic UI / shadcn/ui components in
// ./ui/*.tsx (vendored from their registries). Call sites keep the
// app-level API and visual classes; the interactive behaviour
// (focus trap, dismissal, keyboard navigation, positioning) is the
// official component's, not a local reimplementation.

export function Tip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={8}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

export function IconButton({
  title,
  onClick,
  children,
  active,
  className,
  disabled,
  ariaPressed,
  ariaExpanded,
}: {
  title: string;
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  children: ReactNode;
  active?: boolean;
  className?: string;
  disabled?: boolean;
  ariaPressed?: boolean;
  ariaExpanded?: boolean;
}) {
  return (
    <Tip label={title}>
      <Button variant="ghost" size="icon"
        type="button"
        className={cn("icon-btn size-[30px] shrink-0 rounded-md text-muted-foreground hover:bg-[var(--sidebar-hover)] hover:text-foreground disabled:opacity-40 [&.on]:text-[var(--brand3)] [&_svg:not([class*='size-'])]:size-auto", active && "on", className)}
        aria-label={title}
        aria-pressed={ariaPressed}
        aria-expanded={ariaExpanded}
        onClick={onClick}
        disabled={disabled}
      >
        {children}
      </Button>
    </Tip>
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
    <ShadcnSwitch
      checked={checked}
      onCheckedChange={onChange}
      aria-label={label}
      disabled={disabled}
      className="h-5 w-[34px] border border-[var(--border-strong)] data-[state=checked]:bg-[var(--brand1)] data-[state=unchecked]:bg-[var(--input)]"
    />
  );
}

/**
 * Sliding indicator for the official ToggleGroup / Tabs: measures the
 * active item and springs a thumb under it (Animated Tabs language).
 * The official component still owns selection and keyboard behaviour;
 * this only paints the moving surface. Buttons must stay transparent
 * (see @utility has-seg-thumb in styles/utilities.css) so the thumb shows through.
 */
export function useSlidingThumb(activeKey: unknown) {
  const ref = useRef<HTMLElement | null>(null);
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const measure = useCallback(() => {
    const root = ref.current;
    if (!root) return;
    const active = root.querySelector<HTMLElement>(
      ':scope > [data-state="active"], :scope > [data-state="on"], :scope > .active',
    );
    if (!active) {
      setBox(null);
      return;
    }
    const next = { x: active.offsetLeft, y: active.offsetTop, w: active.offsetWidth, h: active.offsetHeight };
    setBox((prev) =>
      prev && prev.x === next.x && prev.y === next.y && prev.w === next.w && prev.h === next.h ? prev : next,
    );
  }, []);
  useLayoutEffect(() => {
    measure();
    const root = ref.current;
    if (!root) return;
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    root.querySelectorAll(":scope > button").forEach((el) => observer.observe(el));
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [measure, activeKey]);
  const thumb = box ? (
    <span
      aria-hidden="true"
      className="seg-thumb"
      style={{ transform: `translate(${box.x}px, ${box.y}px)`, width: box.w, height: box.h }}
    />
  ) : null;
  return { ref, thumb, hasThumb: box !== null };
}

/** Segmented control: shadcn ToggleGroup (single-select). */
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
  const { ref, thumb, hasThumb } = useSlidingThumb(value);
  return (
    <ToggleGroup
      ref={ref as React.Ref<HTMLDivElement>}
      type="single"
      value={value}
      onValueChange={(next) => {
        if (next) onChange(next as T);
      }}
      aria-label={label}
      disabled={disabled}
      className={cn("seg-control inline-flex gap-px rounded-lg bg-secondary p-0.5 [&>button]:min-w-0 [&>button]:rounded-md [&>button]:px-[9px] [&>button]:py-1 [&>button]:text-xs [&>button]:font-normal [&>button]:whitespace-nowrap [&>button]:text-muted-foreground [&>button:hover:not(:disabled)]:text-foreground [&>button:hover:not(.active)]:bg-transparent [&>button.active]:bg-card [&>button.active]:font-semibold [&>button.active]:text-foreground [&>button.active]:shadow-[var(--shadow-sm)] [&>button:disabled]:opacity-50", hasThumb && "has-seg-thumb", className)}
    >
      {thumb}
      {options.map((option) => (
        <ToggleGroupItem
          key={option.value}
          value={option.value}
          className={cn("h-auto", value === option.value && "active")}
        >
          {option.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/**
 * Modal: shadcn Dialog. With `dismissible={false}` there is no close
 * button and Escape / overlay clicks do nothing: the caller must
 * offer explicit choices in the footer (e.g. save-conflict
 * resolution, where dismissing used to re-trigger autosave forever).
 */
export function Modal({
  title,
  subtitle,
  open,
  onClose,
  children,
  footer,
  wide,
  dismissible = true,
}: {
  title: string;
  subtitle?: string;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  dismissible?: boolean;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && dismissible) onClose();
      }}
    >
      <DialogContent
        className={cn("modal gap-0 p-0 sm:max-w-none flex max-h-[86dvh] w-[min(440px,100%)] flex-col overflow-hidden rounded-[14px] border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-lg)] [&.wide]:w-[min(760px,100%)]", wide && "wide")}
        showCloseButton={dismissible}
        onEscapeKeyDown={dismissible ? undefined : (event) => event.preventDefault()}
        onPointerDownOutside={dismissible ? undefined : (event) => event.preventDefault()}
        {...(subtitle ? {} : { "aria-describedby": undefined })}
      >
        <div className="modal-head flex items-start justify-between gap-3 pt-4 pr-11 pb-2 pl-[18px] [&_h2]:m-0 [&_h2]:text-base [&_h2]:font-[680] [&_p]:mt-1 [&_p]:text-xs [&_p]:text-muted-foreground">
          <div>
            <DialogTitle>{title}</DialogTitle>
            {subtitle && <DialogDescription>{subtitle}</DialogDescription>}
          </div>
        </div>
        <div className="modal-body overflow-y-auto px-[18px] pt-2 pb-3.5">{children}</div>
        {footer && <div className="modal-foot flex justify-end gap-2 border-t border-[color:var(--border)] px-[18px] pt-2.5 pb-3.5">{footer}</div>}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Confirm dialog: shadcn AlertDialog (no overlay-click dismissal).
 * If onConfirm returns a promise the dialog stays open and the caller
 * owns closing it (e.g. only on success); a void return closes at once.
 * `busy` disables both buttons while that promise is in flight.
 */
export function ConfirmModal({
  open,
  title,
  message,
  confirmLabel,
  danger,
  busy,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void | Promise<unknown>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <AlertDialogContent className="modal gap-0 p-0 sm:max-w-none flex max-h-[86dvh] w-[min(440px,100%)] flex-col overflow-hidden rounded-[14px] border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-lg)] [&.wide]:w-[min(760px,100%)]">
        <div className="modal-head flex items-start justify-between gap-3 pt-4 pr-11 pb-2 pl-[18px] [&_h2]:m-0 [&_h2]:text-base [&_h2]:font-[680] [&_p]:mt-1 [&_p]:text-xs [&_p]:text-muted-foreground">
          <div>
            <AlertDialogTitle>{title}</AlertDialogTitle>
          </div>
        </div>
        <div className="modal-body overflow-y-auto px-[18px] pt-2 pb-3.5">
          <AlertDialogDescription className="text-sm text-[var(--muted-foreground)]">
            {message}
          </AlertDialogDescription>
        </div>
        <div className="modal-foot flex justify-end gap-2 border-t border-[color:var(--border)] px-[18px] pt-2.5 pb-3.5">
          <AlertDialogCancel variant="outline" className="btn btn-outline h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent" disabled={busy}>
            {t("取消", "Cancel")}
          </AlertDialogCancel>
          <AlertDialogAction
            variant={danger ? "destructive" : "default"}
            className={cn("btn h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto", danger ? "btn-danger border-[color:rgba(224,62,62,0.4)] bg-card text-destructive shadow-none hover:bg-[rgba(224,62,62,0.08)] hover:text-destructive" : "btn-primary bg-primary text-primary-foreground shadow-[var(--shadow-sm)] hover:opacity-[0.88]")}
            disabled={busy}
            onClick={(event) => {
              if (onConfirm() instanceof Promise) event.preventDefault();
            }}
          >
            {confirmLabel}
          </AlertDialogAction>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Portal to <body>: fixed layers escape transformed/filtered ancestors. */
export function BodyPortal({ children }: { children: ReactNode }) {
  return createPortal(children, document.body);
}

/**
 * Anchored floating panel for editor surfaces (slash menu, completion,
 * selection toolbar, block menu). No official component covers these:
 * the anchor is a text selection or block row, placement is custom,
 * and the editor must keep focus. Menus with a real trigger button use
 * the official Dropdown below instead.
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
  onClose,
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
  /** Dismiss on outside pointerdown / Escape (icon & cover pickers). */
  onClose?: () => void;
  children: ReactNode;
}) {
  const anchorRef = useRef<HTMLSpanElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; width?: number; side: "below" | "above" } | null>(null);
  const lostRef = useRef(onAnchorLost);
  lostRef.current = onAnchorLost;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open || !onClose) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      // Inside the panel, or on the anchor's container (which holds
      // the trigger button — its own click toggles): keep open.
      if (panelRef.current?.contains(target)) return;
      if (anchorRef.current?.parentElement?.contains(target)) return;
      closeRef.current?.();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeRef.current?.();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, onClose]);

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

/**
 * Menu items are written as plain buttons / `.menu-sep` dividers at
 * call sites; wrap them in the official DropdownMenuItem /
 * DropdownMenuSeparator so styling, keyboard navigation, typeahead
 * and dismissal are shadcn/Radix's — no app menu skin. The legacy
 * marker classes (menu-item/danger/active) are consumed here and
 * never reach the DOM. Non-item children (menu headers/footers)
 * pass through unchanged.
 */
function officialMenuChildren(children: ReactNode): ReactNode {
  return Children.map(children, (child) => {
    if (!isValidElement(child)) return child;
    const element = child as ReactElement<{ className?: string; children?: ReactNode }>;
    const className = element.props.className ?? "";
    if (element.type === "button" && className.split(/\s+/).includes("menu-item")) {
      const classes = className.split(/\s+/).filter(Boolean);
      // asChild renders a <button>, which shrinks to its content unlike
      // the default DropdownMenuItem div: force full-row width so the
      // highlight spans the menu and trailing counts (ml-auto) align right.
      const rest = classes.filter((c) => !["menu-item", "danger", "active"].includes(c));
      rest.push("w-full", "text-left");
      if (classes.includes("active")) rest.push("bg-accent", "font-semibold");
      return (
        <DropdownMenuItem
          asChild
          variant={classes.includes("danger") ? "destructive" : "default"}
        >
          {cloneElement(element, { className: rest.join(" ") || undefined })}
        </DropdownMenuItem>
      );
    }
    if (element.type === "div" && className.split(/\s+/).includes("menu-sep")) {
      return <DropdownMenuSeparator />;
    }
    if (element.props.children) {
      return cloneElement(element, undefined, officialMenuChildren(element.props.children));
    }
    return element;
  });
}

/**
 * Dropdown menu: shadcn DropdownMenu. The trigger button lives at the
 * call site (sibling of this component, toggling `open`), so the
 * official trigger is an invisible anchor filling the relatively
 * positioned parent — the same box the old anchored portal measured.
 */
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
  const upward = className?.includes("user-menu");
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DropdownMenuTrigger asChild>
        <span
          aria-hidden="true"
          tabIndex={-1}
          className="pointer-events-none absolute inset-0"
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side={upward ? "top" : "bottom"}
        align={upward ? "start" : "end"}
        sideOffset={upward ? 6 : 4}
        collisionPadding={8}
        className={cn(
          upward && "w-(--radix-dropdown-menu-trigger-width)",
          className,
        )}
      >
        {officialMenuChildren(children)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const BLANK_VALUE = "__mica_blank__";

export type SettingOption = {
  value: string;
  label: string;
  /** Group heading; options sharing a group render under one heading. */
  group?: string;
  /** Secondary text (e.g. UTC offset, sample glyphs). */
  hint?: string;
  /** Inline style for the label/hint, e.g. a font specimen. */
  sampleStyle?: React.CSSProperties;
};

/**
 * Form select: shadcn Select. Empty-string option values (blank
 * template) are mapped to a sentinel because Radix reserves "".
 * With `searchable`, the official shadcn Command (cmdk) inside a
 * Popover provides search + grouping + specimens for long lists
 * (time zones, fonts) instead of a plain dropdown.
 */
export function SettingSelect({
  value,
  options,
  onChange,
  ariaLabel,
  disabled,
  className,
  searchable,
  searchPlaceholder,
  emptyLabel,
}: {
  value: string;
  options: SettingOption[];
  onChange: (next: string) => void;
  ariaLabel?: string;
  disabled?: boolean;
  className?: string;
  searchable?: boolean;
  searchPlaceholder?: string;
  emptyLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  if (searchable) {
    const current = options.find((option) => option.value === value);
    const groups: { name: string; options: SettingOption[] }[] = [];
    for (const option of options) {
      const name = option.group ?? "";
      let bucket = groups.find((g) => g.name === name);
      if (!bucket) {
        bucket = { name, options: [] };
        groups.push(bucket);
      }
      bucket.options.push(option);
    }
    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            role="combobox"
            aria-expanded={open}
            aria-label={ariaLabel}
            disabled={disabled}
            className={cn("setting-input setting-combobox h-8! w-full rounded-[7px] border-[color:var(--border-strong)] bg-background px-[9px] py-0 text-[13px] text-foreground shadow-none outline-none md:text-[13px] dark:bg-background focus-visible:border-[color:var(--link)] focus-visible:shadow-[0_0_0_3px_var(--ring)] focus-visible:ring-0 disabled:bg-muted disabled:opacity-55", className)}
          >
            <span className="truncate" style={current?.sampleStyle}>
              {current?.label ?? value}
            </span>
            <ChevronsUpDown className="size-3.5 shrink-0 opacity-50" />
          </button>
        </PopoverTrigger>
        <PopoverContent className="w-[280px] p-0" align="end">
          <Command>
            <CommandInput placeholder={searchPlaceholder ?? "Search…"} />
            <CommandList className="max-h-[300px]">
              <CommandEmpty>{emptyLabel ?? "No matches"}</CommandEmpty>
              {groups.map((group) => (
                <CommandGroup key={group.name || "_"} heading={group.name || undefined}>
                  {group.options.map((option) => (
                    <CommandItem
                      key={option.value}
                      value={`${option.label} ${option.value} ${option.hint ?? ""}`}
                      onSelect={() => {
                        onChange(option.value);
                        setOpen(false);
                      }}
                    >
                      <Check
                        className={cn("size-3.5 shrink-0", option.value === value ? "opacity-100" : "opacity-0")}
                      />
                      <span className="truncate" style={option.sampleStyle}>
                        {option.label}
                      </span>
                      {option.hint && (
                        <span className="ml-auto shrink-0 text-xs text-[var(--muted-foreground)]" style={option.sampleStyle}>
                          {option.hint}
                        </span>
                      )}
                    </CommandItem>
                  ))}
                </CommandGroup>
              ))}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    );
  }
  return (
    <Select
      value={value === "" ? BLANK_VALUE : value}
      onValueChange={(next) => onChange(next === BLANK_VALUE ? "" : next)}
      disabled={disabled}
    >
      <SelectTrigger aria-label={ariaLabel} className={cn("setting-input h-8! w-full rounded-[7px] border-[color:var(--border-strong)] bg-background px-[9px] py-0 text-[13px] text-foreground shadow-none outline-none md:text-[13px] dark:bg-background focus-visible:border-[color:var(--link)] focus-visible:shadow-[0_0_0_3px_var(--ring)] focus-visible:ring-0 disabled:bg-muted disabled:opacity-55", className)}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem
            key={option.value === "" ? BLANK_VALUE : option.value}
            value={option.value === "" ? BLANK_VALUE : option.value}
          >
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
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

/** Image zoom: Magic UI Lens. Reduced motion renders the plain image. */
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
  const reducedMotion = useReducedMotion();
  const img = <img src={src} alt={alt} loading="lazy" className={imgClassName} />;
  return (
    <span className={cn("lens", className)}>
      {reducedMotion ? (
        img
      ) : (
        <MagicLens zoomFactor={1.9} lensSize={240} ariaLabel={alt}>
          {img}
        </MagicLens>
      )}
    </span>
  );
}
