// UI layer for the Tiptap editor: block menu (shared by drag
// handle, right-click and mobile long-press), block-selection
// toolbar, selection bubble menu, slash menu, mobile keyboard
// toolbar and link hover toolbar. Each subsystem lives in
// ./menus/*; this entry re-exports the public surface so existing
// imports keep working. Menus are the official shadcn
// DropdownMenu/ContextMenu/Dialog/Command/Popover/ToggleGroup/
// Tooltip/Button vendored in components/ui (no hand-rolled
// imitations); every floating tool is an overlay and never changes
// block layout (size-stability hard constraint).
export { BlockMenuItems, type BlockMenuActions } from "./menus/block-menu";
export {
  BlockSelectionToolbar,
  pointerDownKeepsBlockSelection,
} from "./menus/block-selection";
export {
  MOBILE_TOOLBAR_QUERY,
  SelectionToolbar,
  mobileBarMode,
  selectionAllowsInlineFormat,
  selectionContainsAtom,
  selectionContextKind,
  selectionHidesBlockHandle,
  selectionMenuShouldShow,
  wikiLinkMatches,
  type MobileBarMode,
  type SelectionContextKind,
} from "./menus/selection";
export { makeSlash, slashContextAt } from "./menus/slash";
export { MobileToolbar } from "./menus/mobile";
export { LinkHoverToolbar, TagHoverToolbar } from "./menus/link-hover";
