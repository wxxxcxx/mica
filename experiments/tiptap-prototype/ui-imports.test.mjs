// Smoke test: the editor-UI packages from the official Notion-like template
// inventory install and import cleanly at the pinned version. These add no
// Markdown syntax, so they are outside the round-trip harness; this only
// proves the dependency set resolves. Behaviour (drag handle, menus, slash)
// still needs a browser prototype before any migration.
import { test } from "node:test";
import assert from "node:assert/strict";

test("template UI packages import", async () => {
  const react = await import("@tiptap/react");
  assert.equal(typeof react.useEditor, "function");
  assert.ok(react.EditorContent);

  const drag = await import("@tiptap/extension-drag-handle-react");
  assert.ok(drag.DragHandle);

  const bubble = await import("@tiptap/extension-bubble-menu");
  assert.ok(bubble.BubbleMenu);

  const floating = await import("@tiptap/extension-floating-menu");
  assert.ok(floating.FloatingMenu);

  const suggestion = await import("@tiptap/suggestion");
  assert.ok(suggestion.Suggestion);

  const fileHandler = await import("@tiptap/extension-file-handler");
  assert.ok(fileHandler.FileHandler);

  const details = await import("@tiptap/extension-details");
  assert.ok(details.Details);

  const lowlight = await import("@tiptap/extension-code-block-lowlight");
  assert.ok(lowlight.CodeBlockLowlight);
});

test("code-block-lowlight keeps the codeBlock markdown spec", async () => {
  const { MarkdownManager } = await import("@tiptap/markdown");
  const StarterKit = (await import("@tiptap/starter-kit")).default;
  const { CodeBlockLowlight } = await import("@tiptap/extension-code-block-lowlight");
  const { createLowlight, common } = await import("lowlight");
  const manager = new MarkdownManager({
    extensions: [
      StarterKit.configure({ codeBlock: false }),
      CodeBlockLowlight.configure({ lowlight: createLowlight(common) }),
    ],
  });
  const src = "```mermaid\ngraph TD\n  A-->B\n```";
  assert.equal(manager.serialize(manager.parse(src)).replace(/\n+$/, ""), src);
});
