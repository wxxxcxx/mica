// Generic renderer for element-declared actions: one
// implementation for the shadcn Dropdown and Context primitives.
// Elements declare actions in ../elements/<name>/; this file only
// knows the action shape.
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
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "../../ui/dropdown-menu";
import type { ElementAction } from "../elements/definition";

export function ElementActionItems({
  actions,
  variant,
}: {
  actions: ElementAction[];
  variant: "dropdown" | "context";
}) {
  const { lang } = useTranslation();
  const Item = variant === "dropdown" ? DropdownMenuItem : ContextMenuItem;
  const Sep = variant === "dropdown" ? DropdownMenuSeparator : ContextMenuSeparator;
  const Sub = variant === "dropdown" ? DropdownMenuSub : ContextMenuSub;
  const SubTrigger = variant === "dropdown" ? DropdownMenuSubTrigger : ContextMenuSubTrigger;
  const SubContent = variant === "dropdown" ? DropdownMenuSubContent : ContextMenuSubContent;
  const Shortcut = variant === "dropdown" ? DropdownMenuShortcut : ContextMenuShortcut;

  const render = (action: ElementAction) => {
    const Icon = action.icon;
    if (action.submenu) {
      return (
        <Sub key={action.id}>
          <SubTrigger disabled={action.disabled}>
            <Icon />
            {tr(lang, action.label.zh, action.label.en)}
          </SubTrigger>
          <SubContent>{action.submenu.map(render)}</SubContent>
        </Sub>
      );
    }
    return (
      <Item
        key={action.id}
        disabled={action.disabled}
        className={action.danger ? "text-destructive" : undefined}
        onSelect={action.run}
      >
        <Icon />
        {tr(lang, action.label.zh, action.label.en)}
        {action.shortcut && <Shortcut>{action.shortcut}</Shortcut>}
      </Item>
    );
  };

  return (
    <>
      {actions.map((action) => (
        <Fragment key={action.id}>
          {action.separatorBefore && <Sep />}
          {render(action)}
        </Fragment>
      ))}
    </>
  );
}
