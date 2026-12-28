import { describe, expect, test } from "bun:test";
import {
  bindingText,
  loadPrefs,
  matchesShortcut,
  SHORTCUT_DEFS,
  type ShortcutBinding,
} from "../src/lib/prefs";

const modK: ShortcutBinding = { mod: true, alt: false, shift: false, key: "k" };

function keyEvent(init: Partial<KeyboardEvent> & { key: string }): KeyboardEvent {
  return {
    code: "",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    keyCode: 0,
    defaultPrevented: false,
    ...init,
  } as KeyboardEvent;
}

describe("global shortcut matching", () => {
  test("fires for an unconsumed Mod-K outside the editor", () => {
    expect(matchesShortcut(keyEvent({ key: "k", code: "KeyK", metaKey: true }), modK)).toBe(true);
    expect(matchesShortcut(keyEvent({ key: "k", code: "KeyK", ctrlKey: true }), modK)).toBe(true);
  });

  test("does not fire when the editor keymap already consumed the key", () => {
    // ProseMirror preventDefaults Mod-K (link editor) / Mod-E (inline
    // code) but lets the event bubble to window; the global command
    // bound to the same combo must stay silent.
    const consumed = keyEvent({ key: "k", code: "KeyK", metaKey: true, defaultPrevented: true });
    expect(matchesShortcut(consumed, modK)).toBe(false);
  });

  test("palette toggle exception ignores defaultPrevented only when asked", () => {
    // cmdk consumes Ctrl-K for selection movement while the palette is
    // open; the toggle still has to close it.
    const consumed = keyEvent({ key: "k", code: "KeyK", ctrlKey: true, defaultPrevented: true });
    expect(matchesShortcut(consumed, modK, { ignoreDefaultPrevented: true })).toBe(true);
    expect(matchesShortcut(consumed, modK, { ignoreDefaultPrevented: false })).toBe(false);
  });

  test("unbound and non-matching bindings never fire", () => {
    const event = keyEvent({ key: "k", code: "KeyK", metaKey: true });
    expect(matchesShortcut(event, null)).toBe(false);
    expect(matchesShortcut(event, undefined)).toBe(false);
    expect(matchesShortcut(event, { ...modK, shift: true })).toBe(false);
  });

  test("markdown source default is Mod-Shift-E, distinct from inline code Mod-E", () => {
    const def = SHORTCUT_DEFS.find((item) => item.id === "markdownSource");
    expect(def?.def).toEqual({ mod: true, alt: false, shift: true, key: "e" });
    // Settings page renders the binding from the def, so this is the
    // exact label an Apple user sees for Markdown source.
    expect(bindingText(def?.def, true)).toBe("⌘⇧E");
    expect(bindingText(def?.def, false)).toBe("Ctrl+Shift+E");
  });

  test("stored legacy defaults migrate, explicit bindings are kept", () => {
    const store = new Map<string, string>();
    const original = globalThis.localStorage;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
        removeItem: (key: string) => void store.delete(key),
      },
    });
    try {
      store.set(
        "mica.prefs.v1",
        JSON.stringify({
          shortcuts: {
            // Pre-design default: migrates to Mod-Shift-E.
            markdownSource: { mod: true, alt: false, shift: true, key: "m" },
            // Explicit custom binding: kept as-is.
            commandPalette: { mod: true, alt: false, shift: true, key: "p" },
          },
        }),
      );
      const prefs = loadPrefs();
      expect(prefs.shortcuts.markdownSource).toEqual({
        mod: true,
        alt: false,
        shift: true,
        key: "e",
      });
      expect(prefs.shortcuts.commandPalette).toEqual({
        mod: true,
        alt: false,
        shift: true,
        key: "p",
      });
    } finally {
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: original,
      });
    }
  });
});
