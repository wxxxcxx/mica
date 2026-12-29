// External-link mark: the official Tiptap Link extension owns parsing,
// schema and attributes; this wrapper only fixes Markdown rendering of
// destinations containing spaces or parentheses (angle brackets).
import { Link } from "@tiptap/extension-link";
import { angleDest } from "../shared/markdown";

export const MicaLink = Link.extend({
  renderMarkdown(node, helpers) {
    const href = angleDest(String(node.attrs?.href ?? ""));
    const title = String(node.attrs?.title ?? "").replace(/["\\]/g, "\\$&");
    const text = helpers.renderChildren(node);
    return title ? `[${text}](${href} "${title}")` : `[${text}](${href})`;
  },
});
