// Keyboard-bar positioning math (2026-12-28 real-device bug: the
// mobile editor toolbar floated above the keyboard with content
// visible underneath, because bottom-inset math anchored it to
// the layout viewport's bottom via innerHeight, which disagrees
// with the fixed containing block when Android Chrome shows the
// bottom omnibox). The bar is now top-anchored and translated so
// its bottom edge lands on the visual viewport's bottom edge;
// these pin that math for each browser behaviour.
import { describe, expect, test } from "bun:test";
import {
  bottomInset,
  isKeyboardOpen,
  keyboardBarTranslateY,
  visualViewportBottom,
} from "../src/lib/keyboardBar";

const BAR = 57;

describe("keyboardBarTranslateY", () => {
  test("no keyboard: bar bottom on the screen bottom", () => {
    const viewport = { offsetTop: 0, height: 844 };
    expect(keyboardBarTranslateY(viewport, BAR, 0) + BAR).toBe(844);
  });

  test("resizes-visual keyboard: layout viewport unchanged, visual shrinks", () => {
    // innerHeight stays 844; keyboard covers the bottom 320px.
    const viewport = { offsetTop: 0, height: 524 };
    expect(keyboardBarTranslateY(viewport, BAR, 0) + BAR).toBe(524);
  });

  test("visual viewport panned up to reveal the caret (offsetTop > 0)", () => {
    const viewport = { offsetTop: 120, height: 524 };
    expect(keyboardBarTranslateY(viewport, BAR, 0) + BAR).toBe(644);
    expect(visualViewportBottom(viewport)).toBe(644);
  });

  test("resizes-content keyboard: both viewports shrink together", () => {
    const viewport = { offsetTop: 0, height: 524 };
    expect(keyboardBarTranslateY(viewport, BAR, 0) + BAR).toBe(524);
  });

  test("bottom omnibox strip: bar hugs the visible bottom, not innerHeight", () => {
    // Regression case: innerHeight 844 includes the strip the
    // bottom omnibox + keyboard cover; the visible web area ends
    // at 468. Old math set bottom = 844 - 468 = 376 and the bar
    // floated an omnibox-height above the keyboard.
    const viewport = { offsetTop: 0, height: 468 };
    expect(bottomInset(844, viewport)).toBe(376);
    expect(keyboardBarTranslateY(viewport, BAR, 0) + BAR).toBe(468);
  });

  test("keyboard height change (symbol/number pad) is followed", () => {
    expect(keyboardBarTranslateY({ offsetTop: 0, height: 524 }, BAR, 0) + BAR).toBe(524);
    expect(keyboardBarTranslateY({ offsetTop: 0, height: 604 }, BAR, 0) + BAR).toBe(604);
  });

  test("closed offset rests the bar above the tab bar", () => {
    const viewport = { offsetTop: 0, height: 844 };
    expect(keyboardBarTranslateY(viewport, BAR, 58) + BAR).toBe(844 - 58);
  });

  test("bar taller than the visible band pins to the top", () => {
    expect(keyboardBarTranslateY({ offsetTop: 0, height: 40 }, BAR, 0)).toBe(0);
  });
});

describe("isKeyboardOpen", () => {
  test("bottom omnibox alone is not a keyboard", () => {
    // Baseline already excludes the omnibox; inset is its height.
    const viewport = { offsetTop: 0, height: 788 };
    expect(isKeyboardOpen(viewport, 788, 844)).toBe(false);
  });

  test("shrink below the no-keyboard baseline is a keyboard", () => {
    const viewport = { offsetTop: 0, height: 468 };
    expect(isKeyboardOpen(viewport, 788, 844)).toBe(true);
  });

  test("omnibox hiding (height grows) updates the baseline, not a keyboard", () => {
    const viewport = { offsetTop: 0, height: 844 };
    expect(isKeyboardOpen(viewport, 844, 844)).toBe(false);
  });

  test("page loaded with keyboard open: large inset still counts", () => {
    const viewport = { offsetTop: 0, height: 468 };
    expect(isKeyboardOpen(viewport, 468, 844)).toBe(true);
  });

  test("small shrink (dynamic toolbar) is not a keyboard", () => {
    const viewport = { offsetTop: 0, height: 788 };
    expect(isKeyboardOpen(viewport, 844, 844)).toBe(false);
  });
});
