import { useRef } from "react";
import type { EditorHostRef } from "../host";
import { splitWikiInner, joinWiki } from "./shared";
import { Node, mergeAttributes } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";
import { cn } from "@/lib/utils";
import { wikilinkClass, wikilinkUnresolvedClass } from "@/lib/homeEditorClasses";
import { isNodeSelected, isTouchPointer, nodePos } from "../tapmodel";
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react";

// ---------------------------------------------------------------- WikiLink
// Click policy (editing-first, same as external links and #tags):
// in editing mode a plain click only selects the atom — clicking a
// note link while writing must never navigate away and lose the
// editing position. Opening is explicit: Mod-click (Cmd/Ctrl) or
// middle click. Touch has no modifier, so it follows the rendered-
// block two-stage model: first tap selects, second tap opens.
// Reading mode has no caret to protect, so a plain click/tap opens
// directly. Shift/Alt clicks are selection gestures and never
// navigate, in either mode.
export type WikiLinkClickEvent = {
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  button?: number;
  /** 0 for keyboard activation (Enter/Space on the focused button). */
  detail?: number;
};

export type WikiLinkClickContext = {
  readOnly: boolean;
  touch: boolean;
  /** Selection state at pointerdown, before this click selects. */
  wasSelected: boolean;
};

/** Whether this click on a wikilink opens the note instead of
 *  selecting the atom / extending the selection. */
export function wikiLinkClickOpens(
  event: WikiLinkClickEvent,
  context: WikiLinkClickContext,
): boolean {
  if (event.shiftKey || event.altKey) return false;
  if (event.button === 1) return true; // middle click, both modes
  if (event.button !== undefined && event.button !== 0) return false;
  if (event.detail === 0) return true; // keyboard activation is explicit
  if (context.readOnly) return true;
  if (event.metaKey || event.ctrlKey) return true;
  // Touch editing: second tap on the already-selected atom opens.
  return context.touch && context.wasSelected;
}

function WikiLinkView({
  node,
  hostRef,
  editor,
  getPos,
}: ReactNodeViewProps & { hostRef: EditorHostRef }) {
  const host = hostRef.current;
  const target = String(node.attrs.target ?? "");
  const label = String(node.attrs.alias || target);
  const unresolved = !host.vault.isWikiResolved(target);
  // Pointer kind + selection state at pointerdown: by click time
  // this click may already have selected the atom, so "second tap"
  // is only observable here (same reason as tapmodel's tracker).
  const tapRef = useRef({ touch: false, wasSelected: false });
  const opens = (event: WikiLinkClickEvent) =>
    wikiLinkClickOpens(event, {
      readOnly: hostRef.current.session.readOnly,
      touch: tapRef.current.touch,
      wasSelected: tapRef.current.wasSelected,
    });
  const selectAtom = () => {
    const pos = nodePos(getPos);
    if (pos === null || editor.isDestroyed) return;
    editor.view.dispatch(
      editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)),
    );
    editor.view.focus();
  };
  return (
    <NodeViewWrapper as="span" className="mica-wikilink-wrap">
      <button
        type="button"
        className={cn(wikilinkClass, unresolved && wikilinkUnresolvedClass)}
        title={unresolved || label !== target ? target : undefined}
        onPointerDown={(event) => {
          tapRef.current = {
            touch: isTouchPointer(event),
            wasSelected: isNodeSelected(editor, nodePos(getPos)),
          };
        }}
        onMouseDown={(event) => {
          // Keep editor focus/selection ownership: the button must
          // not take focus (a blur would flush + drop the caret).
          // Shift/Alt are selection gestures — let ProseMirror see
          // them so shift-click can extend onto the atom.
          if (!event.shiftKey && !event.altKey) event.preventDefault();
        }}
        onClick={(event) => {
          if (opens(event)) {
            hostRef.current.ui.openWiki(target, false);
          } else if (!event.shiftKey && !event.altKey) {
            // Editing plain click/tap: locate only.
            selectAtom();
          }
        }}
        onAuxClick={(event) => {
          // Middle click never reaches onClick.
          if (event.button !== 1 || !opens(event)) return;
          event.preventDefault();
          hostRef.current.ui.openWiki(target, false);
        }}
      >
        {label}
      </button>
    </NodeViewWrapper>
  );
}

export function makeWikiLink(hostRef: EditorHostRef) {
  return Node.create({
    name: "wikiLink",
    group: "inline",
    inline: true,
    atom: true,
    priority: 1050,
    addAttributes() {
      return { target: { default: "" }, heading: { default: null }, alias: { default: null } };
    },
    parseHTML() {
      return [{ tag: 'a[data-type="wiki-link"]' }];
    },
    renderHTML({ node, HTMLAttributes }) {
      return [
        "a",
        mergeAttributes(HTMLAttributes, {
          "data-type": "wiki-link",
          "data-target": node.attrs.target,
          href: "#",
        }),
        String(node.attrs.alias || node.attrs.target),
      ];
    },
    addNodeView() {
      return ReactNodeViewRenderer((props) => <WikiLinkView {...props} hostRef={hostRef} />);
    },
    markdownTokenizer: {
      name: "wikiLink",
      level: "inline",
      start: (src: string) => src.indexOf("[["),
      tokenize(src: string) {
        const match = /^\[\[([^\]\n]+)\]\]/.exec(src);
        if (!match) return undefined;
        const { target, heading, aliasParts } = splitWikiInner(match[1]);
        if (!target) return undefined;
        return {
          type: "wikiLink",
          raw: match[0],
          target,
          heading,
          alias: aliasParts.length ? aliasParts.join("|") : null,
        };
      },
    },
    parseMarkdown(token: Record<string, unknown>) {
      return {
        type: "wikiLink",
        attrs: { target: token.target as string, heading: token.heading as string | null, alias: token.alias as string | null },
      };
    },
    renderMarkdown(node) {
      const { target, heading, alias } = node.attrs ?? {};
      return `[[${joinWiki({ target: String(target ?? ""), heading: (heading as string) ?? null, aliasParts: alias ? [String(alias)] : [] })}]]`;
    },
  });
}
