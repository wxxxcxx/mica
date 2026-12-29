// Small constructors shared by element definitions
// (elements/<name>/index.ts). Kept out of ./definition so
// the interface file stays declaration-only.
import type {
  ElementAction,
  ElementContext,
  ElementSurface,
  SlashSpec,
} from "./definition";

/** A kind-submenu action before group/order are stamped on:
 *  placement is fixed by the menu assembly in ./actions,
 *  elements only supply the rest. */
export type KindActionInput = Omit<ElementAction, "group" | "order"> & {
  order?: ElementAction["order"];
};

export function kindAction(partial: KindActionInput): ElementAction {
  return { group: "kind", order: {}, ...partial };
}

/** Slash insertion chain: focus and delete the slash range;
 *  each element appends its own insertion command. */
export function slashChain(ctx: ElementContext) {
  return ctx.editor.chain().focus().deleteRange(ctx.range ?? { from: 0, to: 0 });
}

export function catalogueSlash(spec: Omit<SlashSpec, "catalogue">): SlashSpec {
  return { ...spec, catalogue: true };
}

export function extraSlash(
  spec: Omit<SlashSpec, "catalogue" | "desc" | "md" | "kwZh" | "kwEn">,
): SlashSpec {
  return {
    ...spec,
    catalogue: false,
    desc: { zh: "", en: "" },
    md: spec.id === "toc" ? "[[toc]]" : "",
    kwZh: "",
    kwEn: "",
  };
}

/** Toggle action for a mark element (text-range toolbar).
 *  Dispatches the official mark command as a transaction. */
export function markToggleAction(
  id: string,
  label: { zh: string; en: string },
  icon: ElementAction["icon"],
  command: string,
  order: number,
): (ctx: ElementContext) => ElementAction[] {
  return () => [
    {
      id: `mark.${id}`,
      label,
      icon,
      group: "primary",
      order: { toolbar: order, mobile: order },
      active: (ctx) => ctx.editor.isActive(id),
      run: (ctx) => {
        const chain = ctx.editor.chain().focus() as unknown as Record<
          string,
          () => { run: () => boolean }
        >;
        chain[command]?.().run();
      },
    },
  ];
}

export function separatorBeforeSurface(
  action: ElementAction,
  ctx: ElementContext,
  surface: ElementSurface,
): boolean {
  const surfaces =
    typeof action.separatorBefore === "function"
      ? action.separatorBefore(ctx)
      : (action.separatorBefore ?? []);
  return surfaces.includes(surface);
}
