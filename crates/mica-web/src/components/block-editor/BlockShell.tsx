import { useRef, type ReactNode } from "react";
import { GripVertical, Plus } from "lucide-react";
import type { Lang } from "@/lib/i18n";
import { tr } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { BlockKind } from "@/lib/blocks";
import { defaultSelectionScope, type SelectionScope } from "@/lib/blockOps";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "../ui/context-menu";

/**
 * Base block template (batch 1 abstraction layer).
 *
 * Every block kind renders inside BlockShell; the shell owns the shared
 * Notion-style chrome and nothing kind-specific:
 *   - hover handle: `+` add block (Alt+click adds above), `⋮⋮` grip
 *     (drag to reorder, click opens the block menu)
 *   - right-click / long-press block menu (official shadcn ContextMenu)
 *   - drop indicator, selected / dragging / menu-open row state
 *   - selection-menu scope marker (`data-selection-scope`, design §5.1)
 *   - source-edit chip slot and a free overlay slot for kind tools
 *     (fold triangle, table add-row/column bars, image handles, ...)
 *
 * Kind extensions only supply `children` (rendered + editing content),
 * optional `extraMenuEntries`, and an optional `overlay`. They never
 * re-implement handles or menus.
 *
 * Size stability (hard constraint): handle, chip and overlay are
 * absolutely positioned; showing/hiding them never changes the row's
 * box, so edit/read/hover/menu states do not shift surrounding blocks.
 */

export type BlockMenuEntry =
  | {
      type: "item";
      id: string;
      label: string;
      icon?: ReactNode;
      shortcut?: string;
      danger?: boolean;
      disabled?: boolean;
      onSelect: () => void;
    }
  | { type: "separator"; id: string }
  | {
      type: "submenu";
      id: string;
      label: string;
      icon?: ReactNode;
      disabled?: boolean;
      entries: BlockMenuEntry[];
    };

export type BlockShellState = {
  editing?: boolean;
  sourceEditing?: boolean;
  selected?: boolean;
  dragging?: boolean;
  touchDragging?: boolean;
  dropBefore?: boolean;
  dropAfter?: boolean;
  menuOpen?: boolean;
  hidden?: boolean;
};

export type BlockShellProps = {
  index: number;
  kind: BlockKind;
  lang: Lang;
  state?: BlockShellState;
  /** Narrow/widen the §5.1 default for this block (extensions may also
   * mark sub-regions with their own `data-selection-scope`). */
  selectionScope?: SelectionScope;
  /** Desktop hover handle; hidden on narrow layouts (long-press menu). */
  showHandle?: boolean;
  /** Absolutely-positioned chip at the row's top-right (e.g. 源码编辑). */
  sourceChip?: string | null;
  /** Absolutely-positioned kind-specific tools; must not affect layout. */
  overlay?: ReactNode;
  /** Shared block-menu entries built by the editor (cut/copy/paste,
   * turn into, duplicate, delete, source edit, ...). */
  menuEntries: BlockMenuEntry[];
  /** Kind-specific entries appended after the shared ones. */
  extraMenuEntries?: BlockMenuEntry[];
  onAddBlock: (above: boolean) => void;
  onGripPointerDown: (event: React.PointerEvent) => void;
  onGripPointerUp: () => void;
  /** True when the grip click must be swallowed (a drag just ended). */
  suppressGripClick?: () => boolean;
  /** Capture selection context before the menu opens (right-click,
   * long-press and grip click all funnel through here). */
  onMenuContext: () => void;
  onMenuOpenChange: (open: boolean) => void;
  onRowClick: (event: React.MouseEvent) => void;
  onRowPointerDown: (event: React.PointerEvent) => void;
  children: ReactNode;
};

function renderEntries(entries: BlockMenuEntry[]): ReactNode {
  return entries.map((entry) => {
    if (entry.type === "separator") {
      return <ContextMenuSeparator key={entry.id} />;
    }
    if (entry.type === "submenu") {
      return (
        <ContextMenuSub key={entry.id}>
          <ContextMenuSubTrigger disabled={entry.disabled}>
            {entry.icon}
            {entry.label}
          </ContextMenuSubTrigger>
          <ContextMenuSubContent className="min-w-44">
            {renderEntries(entry.entries)}
          </ContextMenuSubContent>
        </ContextMenuSub>
      );
    }
    return (
      <ContextMenuItem
        key={entry.id}
        disabled={entry.disabled}
        variant={entry.danger ? "destructive" : "default"}
        onSelect={entry.onSelect}
      >
        {entry.icon}
        {entry.label}
        {entry.shortcut && (
          <ContextMenuShortcut>{entry.shortcut}</ContextMenuShortcut>
        )}
      </ContextMenuItem>
    );
  });
}

export function BlockShell({
  index,
  kind,
  lang,
  state = {},
  selectionScope,
  showHandle = true,
  sourceChip,
  overlay,
  menuEntries,
  extraMenuEntries,
  onAddBlock,
  onGripPointerDown,
  onGripPointerUp,
  suppressGripClick,
  onMenuContext,
  onMenuOpenChange,
  onRowClick,
  onRowPointerDown,
  children,
}: BlockShellProps) {
  const rowRef = useRef<HTMLDivElement>(null);
  const scope =
    selectionScope ?? defaultSelectionScope(kind, Boolean(state.sourceEditing));

  function openMenuAtGrip(event: React.MouseEvent) {
    // The grip is a drag handle first: a click that ended a drag must not
    // also pop the menu. A plain click opens the same menu as right-click,
    // anchored at the grip, by replaying a contextmenu event on the row so
    // Radix positions it at the pointer.
    if (suppressGripClick?.()) return;
    event.stopPropagation();
    rowRef.current?.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: event.clientX,
        clientY: event.clientY,
        button: 2,
      }),
    );
  }

  return (
    <ContextMenu onOpenChange={onMenuOpenChange}>
      <ContextMenuTrigger asChild>
        <div
          ref={rowRef}
          data-block-row={index}
          data-block-kind={kind}
          data-selection-scope={scope}
          tabIndex={state.selected ? -1 : undefined}
          className={cn(
            "block-row",
            (kind === "table" ||
              kind === "code" ||
              kind === "mermaid" ||
              kind === "math" ||
              kind === "callout") &&
              "struct",
            state.editing && "editing",
            state.sourceEditing && "src-editing",
            state.menuOpen && "menu-open",
            state.dragging && "dragging",
            state.selected && "selected",
            state.touchDragging && "touch-dragging",
            state.dropBefore && "drop-before",
            state.dropAfter && "drop-after",
            state.hidden && "block-fold-hidden",
          )}
          onClick={onRowClick}
          onPointerDown={onRowPointerDown}
          onContextMenu={() => onMenuContext()}
        >
          {showHandle && (
            <div className="block-handle">
              <button
                type="button"
                className="handle-btn"
                title={tr(
                  lang,
                  "在下方添加块（Alt+点击加在上方）",
                  "Add block below (Alt+click adds above)",
                )}
                aria-label={tr(lang, "添加块", "Add block")}
                onClick={(event) => {
                  event.stopPropagation();
                  onAddBlock(event.altKey);
                }}
              >
                <Plus className="size-3.5" />
              </button>
              <button
                type="button"
                className="handle-btn grip-btn"
                title={tr(
                  lang,
                  "拖拽排序 / 点击打开块菜单",
                  "Drag to reorder / click for block menu",
                )}
                aria-label={tr(lang, "块菜单", "Block menu")}
                aria-haspopup="menu"
                onPointerDown={onGripPointerDown}
                onPointerUp={onGripPointerUp}
                onClick={openMenuAtGrip}
              >
                <GripVertical className="size-3.5" />
              </button>
            </div>
          )}
          {sourceChip && <span className="blk-src-chip">{sourceChip}</span>}
          {overlay}
          {children}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className="min-w-52">
        {renderEntries(
          extraMenuEntries?.length
            ? [...menuEntries, ...extraMenuEntries]
            : menuEntries,
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}
