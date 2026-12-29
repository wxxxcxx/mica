// Mermaid preview guard: keeps the text cursor out of code blocks that
// are currently showing the rendered preview and swallows typing over
// them (Backspace/Delete still removes the block, undoably).
import { Extension } from "@tiptap/core";
import { NodeSelection, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { isMermaidPreviewNode } from "./preview";

export function makeMermaidGuard() {
  return Extension.create({
    name: "micaMermaidGuard",
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: new PluginKey("micaMermaidGuard"),
          appendTransaction(_transactions, _oldState, newState) {
            const { selection, doc } = newState;
            if (!(selection instanceof TextSelection)) return null;
            const $from = doc.resolve(selection.from);
            for (let depth = $from.depth; depth > 0; depth -= 1) {
              const node = $from.node(depth);
              if (node.type.name === "codeBlock" && isMermaidPreviewNode(node)) {
                return newState.tr.setSelection(
                  NodeSelection.create(doc, $from.before(depth)),
                );
              }
            }
            return null;
          },
          props: {
            handleTextInput(view) {
              const { selection } = view.state;
              // Typing over a selected preview block would replace it
              // with a paragraph; swallow printable input instead
              // (Backspace/Delete still remove the block, undoably).
              return (
                selection instanceof NodeSelection &&
                isMermaidPreviewNode(selection.node)
              );
            },
          },
        }),
      ];
    },
  });
}

