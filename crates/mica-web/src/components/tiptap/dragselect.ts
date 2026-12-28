// Marquee (rubber-band) block selection: dragging from blank editor
// surface — the gutters beside the text column, the gaps between
// blocks, or the blank area below the last block — selects every
// top-level block the rectangle passes over, as the same
// NodeRangeSelection the grip / Escape / Shift+Arrow entries produce
// (see ./selection). Dragging that starts on a block stays a text
// selection; the caller only arms this machine for blank starts, so
// text drags never reach it. Desktop mouse only: touch keeps the
// long-press model (./longpress) and never arms a marquee.
//
// Pure state machine + geometry, no DOM: TiptapEditor feeds it
// pointer events in scroller-content coordinates (so the rectangle
// stays anchored to the document while edge auto-scroll moves the
// viewport) and performs the side effects each transition reports.

/** Travel from the press point that turns an armed press into a marquee. */
export const MARQUEE_START_PX = 4;

export interface MarqueePoint {
  x: number;
  y: number;
}

export interface MarqueeRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export type MarqueeState =
  | { phase: "idle" }
  | { phase: "armed"; pointerId: number; start: MarqueePoint }
  | {
      phase: "active";
      pointerId: number;
      start: MarqueePoint;
      current: MarqueePoint;
    };

export type MarqueeEvent =
  | { type: "down"; pointerId: number; x: number; y: number }
  | { type: "move"; pointerId: number; x: number; y: number }
  | { type: "up"; pointerId: number }
  | { type: "cancel"; pointerId: number }
  | { type: "escape" };

export type MarqueeEffect =
  | "none"
  /** Threshold crossed: show the rectangle, take over the gesture. */
  | "activate"
  /** Rectangle moved: repaint and re-derive the block range. */
  | "update"
  /** Released while active: keep the derived range, swallow the click. */
  | "commit"
  /** Released before the threshold: a plain click, fully native. */
  | "click"
  /** Escape / pointercancel / second pointer while active: abort and
   *  restore the selection from before the drag. */
  | "cancel";

export const MARQUEE_IDLE: MarqueeState = { phase: "idle" };

export function marqueeTransition(
  state: MarqueeState,
  event: MarqueeEvent,
): { state: MarqueeState; effect: MarqueeEffect } {
  switch (state.phase) {
    case "idle": {
      if (event.type === "down") {
        return {
          state: {
            phase: "armed",
            pointerId: event.pointerId,
            start: { x: event.x, y: event.y },
          },
          effect: "none",
        };
      }
      return { state, effect: "none" };
    }
    case "armed": {
      switch (event.type) {
        case "down":
          // A second pointer means another gesture owns the screen.
          return event.pointerId === state.pointerId
            ? { state, effect: "none" }
            : { state: MARQUEE_IDLE, effect: "none" };
        case "move": {
          if (event.pointerId !== state.pointerId) return { state, effect: "none" };
          const travelled = Math.hypot(event.x - state.start.x, event.y - state.start.y);
          if (travelled <= MARQUEE_START_PX) return { state, effect: "none" };
          return {
            state: {
              phase: "active",
              pointerId: state.pointerId,
              start: state.start,
              current: { x: event.x, y: event.y },
            },
            effect: "activate",
          };
        }
        case "up":
          return event.pointerId === state.pointerId
            ? { state: MARQUEE_IDLE, effect: "click" }
            : { state, effect: "none" };
        case "cancel":
          return event.pointerId === state.pointerId
            ? { state: MARQUEE_IDLE, effect: "none" }
            : { state, effect: "none" };
        case "escape":
          // Nothing was taken over yet; the press just stops arming.
          return { state: MARQUEE_IDLE, effect: "none" };
      }
      break;
    }
    case "active": {
      switch (event.type) {
        case "down":
          return event.pointerId === state.pointerId
            ? { state, effect: "none" }
            : { state: MARQUEE_IDLE, effect: "cancel" };
        case "move":
          if (event.pointerId !== state.pointerId) return { state, effect: "none" };
          return {
            state: { ...state, current: { x: event.x, y: event.y } },
            effect: "update",
          };
        case "up":
          return event.pointerId === state.pointerId
            ? { state: MARQUEE_IDLE, effect: "commit" }
            : { state, effect: "none" };
        case "cancel":
          return event.pointerId === state.pointerId
            ? { state: MARQUEE_IDLE, effect: "cancel" }
            : { state, effect: "none" };
        case "escape":
          return { state: MARQUEE_IDLE, effect: "cancel" };
      }
      break;
    }
  }
  return { state, effect: "none" };
}

/** Normalised rectangle between the press point and the pointer. */
export function marqueeRect(start: MarqueePoint, current: MarqueePoint): MarqueeRect {
  return {
    left: Math.min(start.x, current.x),
    top: Math.min(start.y, current.y),
    right: Math.max(start.x, current.x),
    bottom: Math.max(start.y, current.y),
  };
}

/** Inclusive containment: a press exactly on a block edge is on the block. */
export function pointInRect(point: MarqueePoint, rect: MarqueeRect): boolean {
  return (
    point.x >= rect.left &&
    point.x <= rect.right &&
    point.y >= rect.top &&
    point.y <= rect.bottom
  );
}

/** Strict overlap: merely touching a block edge does not select it. */
export function rectsIntersect(a: MarqueeRect, b: MarqueeRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

/**
 * A press is a marquee start only on blank surface: inside the editor
 * region (the scroll viewport at or below the editor wrap) but not
 * inside any top-level block's rectangle. The gutters beside the
 * column, inter-block gaps and the area below the last block are
 * blank; anything on a block — text or not — is not, so drags from
 * there keep their native meaning (text selection, atom drag).
 * Zero-height blocks (fold-hidden) arrive as `null` and never claim
 * or block a point.
 */
export function isBlankPoint(
  point: MarqueePoint,
  region: MarqueeRect,
  blockRects: readonly (MarqueeRect | null)[],
): boolean {
  if (!pointInRect(point, region)) return false;
  return !blockRects.some((rect) => rect !== null && pointInRect(point, rect));
}

/**
 * First/last top-level block indices the rectangle passes over, or
 * null when it covers none (e.g. dragged purely inside a gutter).
 * The selection is the contiguous range between them: a
 * NodeRangeSelection cannot skip a block the rectangle jumped over.
 */
export function intersectedBlockRange(
  blockRects: readonly (MarqueeRect | null)[],
  rect: MarqueeRect,
): { first: number; last: number } | null {
  let first = -1;
  let last = -1;
  blockRects.forEach((blockRect, index) => {
    if (blockRect === null || !rectsIntersect(rect, blockRect)) return;
    if (first < 0) first = index;
    last = index;
  });
  return first < 0 ? null : { first, last };
}
