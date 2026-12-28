import { Checkbox } from "../../ui/checkbox";
import { useReadOnlyTick, type CtxRef } from "./ctx";
import { demoteBlockAtoms, stripBlankLineIndent } from "./lists";
import { tr } from "@/lib/i18n";
import type { MarkdownToken } from "@tiptap/core";
import { TaskItem } from "@tiptap/extension-task-item";
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react";

// ---------------------------------------------------------------- task item
/** Official shadcn Checkbox in a NodeView; checked text gets a
 *  strikethrough + muted colour (transition only, layout unchanged). */
function TaskItemView({ node, updateAttributes, ctxRef, editor }: ReactNodeViewProps & { ctxRef: CtxRef }) {
  useReadOnlyTick(editor);
  const checked = Boolean(node.attrs.checked);
  return (
    <NodeViewWrapper
      as="li"
      data-type="taskItem"
      data-checked={checked}
      className="mica-task-item"
    >
      <span className="mica-task-check" contentEditable={false}>
        <Checkbox
          checked={checked}
          disabled={ctxRef.current.readOnly}
          aria-label={tr(ctxRef.current.lang, checked ? "标记为未完成" : "标记为已完成", checked ? "Mark as not done" : "Mark as done")}
          className="transition-transform motion-safe:active:scale-90"
          onMouseDown={(event) => event.preventDefault()}
          onCheckedChange={(value) => updateAttributes({ checked: value === true })}
        />
      </span>
      <NodeViewContent
        as="div"
        className="mica-task-content"
        data-checked={checked || undefined}
      />
    </NodeViewWrapper>
  );
}

export function makeTaskItem(ctxRef: CtxRef) {
  return TaskItem.extend({
    addNodeView() {
      return ReactNodeViewRenderer((props) => <TaskItemView {...props} ctxRef={ctxRef} />);
    },
    parseMarkdown(token, helpers) {
      // Block atoms (link card / TOC) nested under a task item demote
      // to an inline paragraph, same as in plain list items below.
      const nested = token.nestedTokens as MarkdownToken[] | undefined;
      return (
        this.parent?.(
          nested ? { ...token, nestedTokens: demoteBlockAtoms(nested, helpers) } : token,
          helpers,
        ) ?? []
      );
    },
    renderMarkdown(node, helpers, ctx) {
      return stripBlankLineIndent(this.parent?.(node, helpers, ctx) ?? "");
    },
  });
}
