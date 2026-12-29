// Mermaid schema-side module: preview registry used by the guard plugin
// and the code-block NodeView entry points.
import type { Node as PMNode } from "@tiptap/pm/model";
import { Extension } from "@tiptap/core";
import { NodeSelection, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";

// Code blocks currently showing the Mermaid preview. Their source is
// not mounted as editable content, and the guard plugin below keeps
// the text cursor out of them entirely (no blind typing into hidden
// source). Keyed by node identity: unchanged nodes keep identity
// across transactions, and the NodeView re-registers on change.
const previewMermaidNodes = new Set<PMNode>();

/** Whether a codeBlock node is currently showing the Mermaid preview. */
export function isMermaidPreviewNode(node: PMNode): boolean {
  return previewMermaidNodes.has(node);
}

/** Unregister a preview node before placing the caret in its source. */
export function unregisterMermaidPreview(node: PMNode) {
  previewMermaidNodes.delete(node);
}

// The NodeView's enterSource for each preview block, so keyboard
// entry (Enter on the NodeSelection, ./keymap) takes the exact same
// path as the second tap / eye button: unregister from the guard,
// flip preview off, caret at the end of the source. Moving the caret
// inside without this would leave the preview mounted (hidden,
// inert source) and the guard would bounce the selection straight
// back to a NodeSelection.
const previewMermaidEnterSource = new Map<PMNode, () => void>();

/** Register a preview block and its enter-source action; returns the
 *  cleanup that unregisters both. */
export function registerMermaidPreview(
  node: PMNode,
  enterSource: () => void,
): () => void {
  previewMermaidNodes.add(node);
  previewMermaidEnterSource.set(node, enterSource);
  return () => {
    previewMermaidNodes.delete(node);
    if (previewMermaidEnterSource.get(node) === enterSource) {
      previewMermaidEnterSource.delete(node);
    }
  };
}

/** Explicitly enter the source of a preview block. False when the
 *  node is not a mounted Mermaid preview (source mode, plain code),
 *  so the caller falls back to the ordinary textblock behaviour. */
export function enterMermaidPreviewSource(node: PMNode): boolean {
  const enterSource = previewMermaidEnterSource.get(node);
  if (!enterSource) return false;
  enterSource();
  return true;
}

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

