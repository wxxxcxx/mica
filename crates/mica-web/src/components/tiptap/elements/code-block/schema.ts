// Code block schema/parser: official CodeBlockLowlight with a longer-fence
// Markdown renderer and 2-space Tab indentation; rendered through ./ui.
import type { EditorHostRef } from "../../host";
import { CodeBlockLowlight } from "@tiptap/extension-code-block-lowlight";
import { ReactNodeViewRenderer } from "@tiptap/react";
import { makeCodeBlockView } from "./ui";

export function makeCodeBlock(hostRef: EditorHostRef, lowlight: unknown) {
  return CodeBlockLowlight.extend({
    addNodeView() {
      return ReactNodeViewRenderer(makeCodeBlockView(hostRef));
    },
    // The stock renderer always uses a three-backtick fence, which
    // truncates code containing a ``` line of its own (the usual
    // four-backtick stock-note shape) on the next open. Pick a fence
    // longer than any backtick run that starts a content line.
    renderMarkdown(node, helpers) {
      const language = String(node.attrs?.language ?? "").replace(/`/g, "");
      const code = node.content?.length ? helpers.renderChildren(node.content) : "";
      let longest = 0;
      for (const line of code.split("\n")) {
        const run = /^[ \t]*(`+)/.exec(line);
        if (run) longest = Math.max(longest, run[1].length);
      }
      const fence = "`".repeat(Math.max(3, longest + 1));
      return code ? `${fence}${language}\n${code}\n${fence}` : `${fence}${language}\n\n${fence}`;
    },
  }).configure({
    lowlight: lowlight as never,
    // Tab/Shift-Tab indent code by 2 spaces per line (AFFiNE
    // INDENT_SYMBOL), matching the Markdown indentation size.
    // Stock handler: caret inserts 2 spaces, a multi-line selection
    // indents every covered line, Shift-Tab strips up to 2 leading
    // spaces. Without this Tab fell through and focus left the editor.
    enableTabIndentation: true,
    tabSize: 2,
  });
}

