// Surround-on-type (AFFiNE bracket keymap): typing an opening bracket
// or quote over a non-empty text selection wraps the selection in the
// pair instead of replacing it, and the selection stays on the inner
// text — so typing `[` twice turns the selection into a wiki link
// (`[[选中]]`), matching AFFiNE's tryConvertToLinkedDoc. Backtick is
// included beyond AFFiNE's pair list so a selection can be code-wrapped
// the same way. Code blocks and inline-code selections never trigger:
// there the typed character is literal code.
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";

/** Opening character → closing character. Only openers trigger. */
export const SURROUND_PAIRS: Record<string, string> = {
  "(": ")",
  "[": "]",
  "{": "}",
  "'": "'",
  '"': '"',
  "`": "`",
  "（": "）",
  "【": "】",
  "《": "》",
  "〈": "〉",
  "「": "」",
  "『": "』",
  "“": "”",
  "‘": "’",
  "«": "»",
};

/**
 * The transaction for typing `text` over the current selection, or
 * null when the keystroke should fall through to normal replacement
 * (collapsed caret, cross-block selection, code context, …).
 */
export function surroundTransaction(state: EditorState, text: string): Transaction | null {
  const close = SURROUND_PAIRS[text];
  if (!close) return null;
  const { selection } = state;
  if (!(selection instanceof TextSelection) || selection.empty) return null;
  const { from, to, $from, $to } = selection;
  if (!$from.sameParent($to) || !$from.parent.isTextblock) return null;
  // Code block (spec.code) or any code-marked text in the selection:
  // the character is literal there.
  if ($from.parent.type.spec.code) return null;
  let hasCode = false;
  let pureText = true;
  state.doc.nodesBetween(from, to, (node) => {
    if (node.isText) {
      if (node.marks.some((mark) => mark.type.name === "code")) hasCode = true;
    } else if (node.isInline && node.type.name !== "hardBreak") {
      pureText = false;
    }
    return true;
  });
  if (hasCode) return null;
  const selected = state.doc.textBetween(from, to, "\n");
  // A backtick inside would break out of the inline-code span the wrap
  // creates; leave that keystroke to normal replacement.
  if (text === "`" && selected.includes("`")) return null;

  // Backtick wraps as inline code, not literal backtick characters:
  // literal ones would serialise escaped (\`…\`) and reload as plain
  // text instead of a code span. The selection stays where it is.
  if (text === "`") {
    const code = state.schema.marks.code;
    if (!code || !pureText) return null;
    return state.tr.addMark(from, to, code.create()).scrollIntoView();
  }

  // `[[选中]]`: the first `[` wrapped the selection and kept it inner,
  // so a second `[` sees `[`/`]` hugging the selection and converts
  // the whole thing to a wiki link instead of wrapping again. Only a
  // plain-text selection that is a valid wiki target converts; anything
  // else (atoms, `|`/`#`/`]` inside) wraps literally as `[[…]]` text.
  if (text === "[" && pureText) {
    const target = selected.trim();
    const before = from > $from.start() ? state.doc.textBetween(from - 1, from) : "";
    const after = to < $from.end() ? state.doc.textBetween(to, to + 1) : "";
    const wikiLink = state.schema.nodes.wikiLink;
    if (
      wikiLink &&
      before === "[" &&
      after === "]" &&
      target &&
      !/[\[\]|#\n]/.test(target)
    ) {
      const node = wikiLink.create({ target, heading: null, alias: null });
      const tr = state.tr.replaceWith(from - 1, to + 1, node);
      // Caret after the link, like completion-inserted wiki links.
      tr.setSelection(TextSelection.create(tr.doc, from - 1 + node.nodeSize));
      return tr.scrollIntoView();
    }
  }

  // Insert closing first so `from` stays valid; bare schema text so the
  // pair does not inherit the selection's marks (a wrapped link keeps
  // its brackets outside the link).
  const tr = state.tr
    .insert(to, state.schema.text(close))
    .insert(from, state.schema.text(text));
  tr.setSelection(TextSelection.create(tr.doc, from + 1, to + 1));
  return tr.scrollIntoView();
}

export function makeSurround() {
  return Extension.create({
    name: "micaSurround",
    // Ahead of the input-rules plugin: typing a backtick over a
    // selection must wrap, not let the code input rule see the
    // replaced text first.
    priority: 1000,
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: new PluginKey("micaSurround"),
          props: {
            handleTextInput(view, from, to, text) {
              const { selection } = view.state;
              if (selection.from !== from || selection.to !== to) return false;
              const tr = surroundTransaction(view.state, text);
              if (!tr) return false;
              view.dispatch(tr);
              return true;
            },
          },
        }),
      ];
    },
  });
}
