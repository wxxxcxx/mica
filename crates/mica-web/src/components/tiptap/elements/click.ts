// The one click matrix executor. Every element declares a
// ClickPolicy in its definition; this decides what a click does:
//
//   edit-first  desktop plain click edits (popover), Mod/middle
//               click activates, reading plain click activates,
//               touch two-stage: first tap selects, second edits
//               (the popover carries the explicit Open action,
//               since touch has no modifier).
//   two-stage   first click/tap selects, second edits, on every
//               pointer (rendered blocks); reading activates.
//   activate    plain click activates in both modes.
//   none        nothing element-specific.
//
// Under every policy Shift/Alt are selection gestures and never
// edit or activate, right click is inert, a live text selection
// (drag-select ending on the element) is left alone, and
// keyboard activation (detail 0) is an explicit activate.
export type ClickPolicy = "edit-first" | "two-stage" | "activate" | "none";

export type ElementClickEvent = {
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  button?: number;
  /** 0 for keyboard activation (Enter/Space on a focused button). */
  detail?: number;
};

export type ElementClickContext = {
  readOnly: boolean;
  touch: boolean;
  /** Selection state at pointerdown, before this click selects:
   *  by click time the click itself has moved the selection, so
   *  callers snapshot this on pointerdown. */
  wasSelected: boolean;
  /** A non-empty text selection is live (drag-select): leave it. */
  selectionGesture?: boolean;
};

/** "select" is the first stage; "selection" means the gesture
 *  belongs to text selection and the element must not interfere. */
export type ClickDecision = "edit" | "activate" | "select" | "selection" | "none";

export function decideElementClick(
  policy: ClickPolicy,
  event: ElementClickEvent,
  context: ElementClickContext,
): ClickDecision {
  if (policy === "none") return "none";
  if (event.shiftKey || event.altKey) return "selection";
  if (context.selectionGesture) return "selection";
  if (event.button === 1) return "activate"; // middle click, both modes
  if (event.button !== undefined && event.button !== 0) return "none";
  if (event.detail === 0) return "activate"; // keyboard activation is explicit
  if (context.readOnly) return "activate";
  if (event.metaKey || event.ctrlKey) return "activate";
  if (policy === "activate") return "activate";
  if (policy === "two-stage") return context.wasSelected ? "edit" : "select";
  // edit-first: touch has no modifier, so the first tap selects
  // and the second edits; a desktop plain click edits at once.
  if (context.touch) return context.wasSelected ? "edit" : "select";
  return "edit";
}

/** Decide and run. Returns the decision so callers that must
 *  claim or release the DOM event can key off it:
 *  "selection"/"none" release it, everything else claims it. */
export function executeElementClick(
  policy: ClickPolicy,
  event: ElementClickEvent,
  context: ElementClickContext,
  handlers: { edit?: () => void; activate?: () => void; select?: () => void },
): ClickDecision {
  const decision = decideElementClick(policy, event, context);
  if (decision === "edit") handlers.edit?.();
  else if (decision === "activate") handlers.activate?.();
  else if (decision === "select") handlers.select?.();
  return decision;
}
