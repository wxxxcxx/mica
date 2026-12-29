// Pure renderers for element actions. Components render the
// action data (label/icon/shortcut/danger/disabled) with official
// shadcn primitives and call action.run(ctx) — which dispatches a
// ProseMirror transaction. No element-type branches live here.
// Language is ambient: read via useTranslation, never a prop.
import { Fragment } from "react";
import { tr } from "@/lib/i18n";
import { useTranslation } from "@/app/preferences";
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "../../ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "../../ui/dropdown-menu";
import { Button } from "../../ui/button";
import { Separator } from "../../ui/separator";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../ui/tooltip";
import { TipButton } from "../official";
import { separatorBeforeSurface } from "./actions";
import {
  actionLabel,
  type ElementAction,
  type ElementContext,
  type ElementSurface,
} from "./definition";

/**
 * Menu items for a list of actions (dropdown or context variant),
 * recursing into submenus. `surface` decides separator placement:
 * the More submenu inside the context sheet renders with surface
 * "context", the flat More dropdown with "more".
 */
export function MenuActionItems({
  actions,
  ctx,
  variant,
  surface,
}: {
  actions: ElementAction[];
  ctx: ElementContext;
  variant: "dropdown" | "context";
  surface: ElementSurface;
}) {
  const { lang } = useTranslation();
  const Item = variant === "dropdown" ? DropdownMenuItem : ContextMenuItem;
  const Sep = variant === "dropdown" ? DropdownMenuSeparator : ContextMenuSeparator;
  const Sub = variant === "dropdown" ? DropdownMenuSub : ContextMenuSub;
  const SubTrigger = variant === "dropdown" ? DropdownMenuSubTrigger : ContextMenuSubTrigger;
  const SubContent = variant === "dropdown" ? DropdownMenuSubContent : ContextMenuSubContent;
  const Shortcut = variant === "dropdown" ? DropdownMenuShortcut : ContextMenuShortcut;
  return (
    <>
      {actions.map((action) => {
        const label = actionLabel(action, ctx);
        const Icon = action.surfaceIcons?.[surface] ?? action.icon;
        const separator = separatorBeforeSurface(action, ctx, surface) ? (
          <Sep />
        ) : null;
        if (action.submenu) {
          return (
            <Fragment key={action.id}>
              {separator}
              <Sub>
                <SubTrigger>
                  {Icon && <Icon />}
                  {tr(lang, label.zh, label.en)}
                </SubTrigger>
                <SubContent>
                  <MenuActionItems
                    actions={action.submenu(ctx)}
                    ctx={ctx}
                    variant={variant}
                    surface={surface}
                  />
                </SubContent>
              </Sub>
            </Fragment>
          );
        }
        return (
          <Fragment key={action.id}>
            {separator}
            <Item
              className={action.danger ? "text-destructive" : undefined}
              disabled={action.disabled?.(ctx) ?? false}
              onSelect={() => action.run?.(ctx)}
            >
              {Icon && <Icon />}
              {tr(lang, label.zh, label.en)}
              {action.shortcut && <Shortcut>{action.shortcut}</Shortcut>}
            </Item>
          </Fragment>
        );
      })}
    </>
  );
}

/**
 * Icon-row buttons for the desktop block toolbar and the mobile
 * block bar. An action with a submenu (desktop Turn into) renders
 * as a dropdown; on mobile the same action's run opens the turn
 * panel, so the mobile row passes `submenuAsButton`.
 */
export function ToolbarActionButtons({
  actions,
  ctx,
  size,
  submenuAsButton = false,
}: {
  actions: ElementAction[];
  ctx: ElementContext;
  size: "desktop" | "mobile";
  submenuAsButton?: boolean;
}) {
  const { lang } = useTranslation();
  const keepSelection = (event: React.MouseEvent) => event.preventDefault();
  return (
    <>
      {actions.map((action) => {
        const label = actionLabel(action, ctx);
        const text = tr(lang, label.zh, label.en);
        const Icon = action.surfaceIcons?.[ctx.surface] ?? action.icon;
        const separator = separatorBeforeSurface(action, ctx, ctx.surface) ? (
          <Separator
            orientation="vertical"
            className={
              size === "mobile"
                ? action.id === "delete"
                  ? "mx-2 h-6 shrink-0 self-center"
                  : "mx-0.5 h-6 shrink-0 self-center"
                : "mx-0.5 h-5 shrink-0 self-center"
            }
          />
        ) : null;
        if (action.submenu && !submenuAsButton) {
          return (
            <Fragment key={action.id}>
              {separator}
              <DropdownMenu modal={false}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <DropdownMenuTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className="size-8 shrink-0"
                        aria-label={text}
                        onMouseDown={keepSelection}
                      >
                        {Icon && <Icon className="size-4" />}
                      </Button>
                    </DropdownMenuTrigger>
                  </TooltipTrigger>
                  <TooltipContent side="top" sideOffset={6}>
                    {text}
                  </TooltipContent>
                </Tooltip>
                <DropdownMenuContent
                  align="start"
                  side="bottom"
                  className="mica-block-sheet"
                  // Turn-into refocuses the editor; Radix returning
                  // focus to the trigger would swallow the next
                  // Ctrl+Z.
                  onCloseAutoFocus={(event) => event.preventDefault()}
                >
                  <MenuActionItems
                    actions={action.submenu(ctx)}
                    ctx={ctx}
                    variant="dropdown"
                    surface={ctx.surface}
                  />
                </DropdownMenuContent>
              </DropdownMenu>
            </Fragment>
          );
        }
        const active = action.active?.(ctx) ?? false;
        return (
          <Fragment key={action.id}>
            {separator}
            <TipButton
              label={text}
              side="top"
              aria-pressed={active || undefined}
              className={
                size === "mobile"
                  ? `size-11 shrink-0 transition-transform motion-safe:active:scale-90 ${active ? "bg-accent text-accent-foreground" : ""} ${action.danger ? "text-destructive hover:text-destructive" : ""}`
                  : `size-8 shrink-0 ${action.danger ? "text-destructive hover:text-destructive" : ""}`
              }
              onMouseDown={keepSelection}
              onClick={() => action.run?.(ctx)}
            >
              {Icon && <Icon className="size-4" />}
            </TipButton>
          </Fragment>
        );
      })}
    </>
  );
}
