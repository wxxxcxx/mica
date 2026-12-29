import { Checkbox } from "../../../ui/checkbox";
import { useReadOnlyTick } from "../../extensions/readOnlyGuard";
import type { EditorHostRef } from "../../host";
import { demoteBlockAtoms, stripBlankLineIndent } from "./extension";
import { tr } from "@/lib/i18n";
import { useTranslation } from "@/app/preferences";
import type { MarkdownToken } from "@tiptap/core";
import { TaskItem } from "@tiptap/extension-task-item";
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react";

// ---------------------------------------------------------------- task item
/** Official shadcn Checkbox in a NodeView; checked text gets a
 *  strikethrough + muted colour (transition only, layout unchanged). */
function TaskItemView({ node, updateAttributes, hostRef, editor }: ReactNodeViewProps & { hostRef: EditorHostRef }) {
  useReadOnlyTick(editor);
  const { lang } = useTranslation();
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
          disabled={hostRef.current.session.readOnly}
          aria-label={tr(lang, checked ? "标记为未完成" : "标记为已完成", checked ? "Mark as not done" : "Mark as done")}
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

export function makeTaskItem(hostRef: EditorHostRef) {
  return TaskItem.extend({
    addNodeView() {
      return ReactNodeViewRenderer((props) => <TaskItemView {...props} hostRef={hostRef} />);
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
    renderMarkdown(node, helpers, host) {
      return stripBlankLineIndent(this.parent?.(node, helpers, host) ?? "");
    },
  });
}
