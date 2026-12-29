// Slim element extension registry: each element declares itself
// once in elements/<name>/, ./registry lists them one per line,
// generic + kind actions are assembled per surface in ./actions
// and rendered by the pure components in ./renderers.
export * from "./types";
export {
  CLICK_MATRIX,
  ELEMENTS,
  clickPolicyFor,
  elementForType,
  elementsForBlock,
  slashCatalogueSpecs,
  slashExtraSpecs,
  slashSpecById,
  turnIntoEntries,
} from "./registry";
export {
  actionsForSurface,
  blockContext,
  genericBlockActions,
  kindSubmenuActions,
  separatorBeforeSurface,
} from "./actions";
export { MenuActionItems, ToolbarActionButtons } from "./renderers";
