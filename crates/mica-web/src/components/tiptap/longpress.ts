// Long-press drag gesture (mobile): press-and-hold a block to lift it,
// then drag to reorder — the Notion pattern that replaces the touch
// grip (the drag handle is hidden on phones; see tiptap.scss).
//
// Pure state machine, no DOM: TiptapEditor feeds it pointer events and
// a timer, and performs the side effects each transition reports.
//
// Gesture contract:
// - Movement beyond MOVE_CANCEL_PX before the hold elapses cancels the
//   press: the finger is scrolling, never fight it.
// - Holding still for LONG_PRESS_MS lifts the block. From there the
//   drag owns the gesture (scrolling is suppressed by the caller).
// - Releasing a lifted-but-unmoved block opens the block menu — this
//   preserves the old stationary long-press menu now that the grip is
//   hidden. Releasing after a real drag drops at the indicator.
// - Escape, pointercancel, or a second finger cancels without
//   committing (dragging back to the origin is a no-op drop, handled
//   by moveBlockToBoundary's own-boundary check).
// - A quick tap (release before the hold) reports nothing, so caret
//   placement and double-tap word selection stay native.

export const LONG_PRESS_MS = 350;
export const MOVE_CANCEL_PX = 10;
/** Travel after lift that turns a held block into a drag (vs. menu). */
export const DRAG_START_PX = 10;

export type LongPressState =
  | { phase: "idle" }
  | {
      phase: "pending";
      pointerId: number;
      startX: number;
      startY: number;
      startedAt: number;
    }
  | {
      phase: "lifted";
      pointerId: number;
      startX: number;
      startY: number;
      dragging: boolean;
    };

export type LongPressEvent =
  | { type: "down"; pointerId: number; x: number; y: number; now: number }
  | { type: "move"; pointerId: number; x: number; y: number }
  | { type: "timer"; now: number }
  | { type: "up"; pointerId: number }
  | { type: "cancel"; pointerId: number }
  | { type: "escape" };

export type LongPressEffect =
  | "none"
  /** Hold elapsed: lift the block (visual + suppress scroll/select). */
  | "lift"
  /** Finger is dragging the lifted block; update indicator/transform. */
  | "drag"
  /** Released after dragging: commit at the current boundary. */
  | "drop"
  /** Released lifted but unmoved: open the block menu. */
  | "menu"
  /** Gesture aborted (scroll takeover, cancel, Escape, 2nd finger). */
  | "cancel";

export const IDLE: LongPressState = { phase: "idle" };

const dist = (x1: number, y1: number, x2: number, y2: number) =>
  Math.hypot(x2 - x1, y2 - y1);

export function longPressTransition(
  state: LongPressState,
  event: LongPressEvent,
): { state: LongPressState; effect: LongPressEffect } {
  switch (state.phase) {
    case "idle": {
      if (event.type === "down") {
        return {
          state: {
            phase: "pending",
            pointerId: event.pointerId,
            startX: event.x,
            startY: event.y,
            startedAt: event.now,
          },
          effect: "none",
        };
      }
      return { state, effect: "none" };
    }
    case "pending": {
      switch (event.type) {
        case "down":
          // A second finger means pinch/scroll intent, not a hold.
          return event.pointerId === state.pointerId
            ? { state, effect: "none" }
            : { state: IDLE, effect: "cancel" };
        case "move":
          if (event.pointerId !== state.pointerId) return { state, effect: "none" };
          return dist(event.x, event.y, state.startX, state.startY) > MOVE_CANCEL_PX
            ? { state: IDLE, effect: "cancel" }
            : { state, effect: "none" };
        case "timer":
          return event.now - state.startedAt >= LONG_PRESS_MS
            ? {
                state: {
                  phase: "lifted",
                  pointerId: state.pointerId,
                  startX: state.startX,
                  startY: state.startY,
                  dragging: false,
                },
                effect: "lift",
              }
            : { state, effect: "none" };
        case "up":
        case "cancel":
          // Tap or browser takeover before the hold: fully native.
          return event.pointerId === state.pointerId
            ? { state: IDLE, effect: "none" }
            : { state, effect: "none" };
        case "escape":
          return { state: IDLE, effect: "none" };
      }
      break;
    }
    case "lifted": {
      switch (event.type) {
        case "down":
          return event.pointerId === state.pointerId
            ? { state, effect: "none" }
            : { state: IDLE, effect: "cancel" };
        case "move": {
          if (event.pointerId !== state.pointerId) return { state, effect: "none" };
          const dragging =
            state.dragging ||
            dist(event.x, event.y, state.startX, state.startY) > DRAG_START_PX;
          return {
            state: { ...state, dragging },
            effect: dragging ? "drag" : "none",
          };
        }
        case "up":
          if (event.pointerId !== state.pointerId) return { state, effect: "none" };
          return { state: IDLE, effect: state.dragging ? "drop" : "menu" };
        case "cancel":
          return event.pointerId === state.pointerId
            ? { state: IDLE, effect: "cancel" }
            : { state, effect: "none" };
        case "escape":
          return { state: IDLE, effect: "cancel" };
        case "timer":
          return { state, effect: "none" };
      }
      break;
    }
  }
  return { state, effect: "none" };
}
