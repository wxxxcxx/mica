import { useEffect, useRef, useState } from "react";
import type { EditorHostRef } from "../host";
import { splitWikiInner, joinWiki } from "./shared";
import { Node, mergeAttributes } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { cn } from "@/lib/utils";
import { wikilinkClass, wikilinkUnresolvedClass } from "@/lib/homeEditorClasses";
import { isNodeSelected, isTouchPointer, nodePos } from "../tapmodel";
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react";

// ---------------------------------------------------------------- WikiLink
// Click policy (editing-first, same as external links and #tags):
// in editing mode a plain click edits the link in place — the atom
// expands to its `[[target|alias]]` source in an inline input
// (Obsidian live-preview style), Enter/blur commits, Esc cancels.
// Clicking a note link while writing must never navigate away and
// lose the editing position; opening is explicit: Mod-click
// (Cmd/Ctrl) or middle click. Touch has no modifier, so it follows
// the rendered-block two-stage model: first tap selects, second
// tap opens. Reading mode has no caret to protect, so a plain
// click/tap opens directly. Shift/Alt clicks are selection
// gestures and never navigate, in either mode.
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

export type WikiLinkAttrs = {
  target: string;
  heading: string | null;
  alias: string | null;
};

/** Canonical `[[target#heading|alias]]` source for the inline editor. */
export function wikiLinkSourceText(attrs: WikiLinkAttrs): string {
  return `[[${joinWiki({
    target: attrs.target,
    heading: attrs.heading,
    aliasParts: attrs.alias ? [attrs.alias] : [],
  })}]]`;
}

/** Parse the inline editor's draft back to attrs. Brackets are
 *  optional (deleting them while editing must not lose the link);
 *  an empty target refuses, so the caller reverts instead. */
export function parseWikiLinkSource(draft: string): WikiLinkAttrs | null {
  let inner = draft.trim();
  if (inner.startsWith("[[")) inner = inner.slice(2);
  if (inner.endsWith("]]")) inner = inner.slice(0, -2);
  const { target, heading, aliasParts } = splitWikiInner(inner);
  if (!target) return null;
  const alias = aliasParts.length ? aliasParts.join("|") : null;
  return { target, heading, alias: alias || null };
}

function WikiLinkView({
  node,
  hostRef,
  editor,
  getPos,
  updateAttributes,
}: ReactNodeViewProps & { hostRef: EditorHostRef }) {
  const host = hostRef.current;
  const target = String(node.attrs.target ?? "");
  const label = String(node.attrs.alias || target);
  const unresolved = !host.vault.isWikiResolved(target);
  // Pointer kind + selection state at pointerdown: by click time
  // this click may already have selected the atom, so "second tap"
  // is only observable here (same reason as tapmodel's tracker).
  const tapRef = useRef({ touch: false, wasSelected: false });
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  // Caret offset (into the source text) requested by the click point.
  const caretRef = useRef<number | null>(null);
  // Enter/Esc settle the edit before blur fires; blur must not
  // commit a second time (or commit an Esc-cancelled draft).
  const settledRef = useRef(false);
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
  const caretAfterAtom = () => {
    const pos = nodePos(getPos);
    if (pos === null || editor.isDestroyed) return;
    const after = TextSelection.near(editor.state.doc.resolve(pos + node.nodeSize), 1);
    editor.view.dispatch(editor.state.tr.setSelection(after));
    editor.view.focus();
  };
  const beginEdit = (event: React.MouseEvent) => {
    const source = wikiLinkSourceText({
      target,
      heading: (node.attrs.heading as string | null) ?? null,
      alias: (node.attrs.alias as string | null) ?? null,
    });
    // Map the click point into the source proportionally, clamped
    // inside the brackets so typing never lands outside them.
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = rect.width > 0 ? (event.clientX - rect.left) / rect.width : 1;
    caretRef.current = Math.max(
      2,
      Math.min(source.length - 2, Math.round(ratio * source.length)),
    );
    settledRef.current = false;
    setDraft(source);
    setEditing(true);
  };
  const settleEdit = (commit: boolean, refocus: "after" | "atom" | null) => {
    if (settledRef.current) return;
    settledRef.current = true;
    setEditing(false);
    if (commit) {
      const attrs = parseWikiLinkSource(draft);
      // Empty target reverts: deleting the text is not a way to
      // delete the link (select the atom and press Delete for that).
      if (attrs) updateAttributes(attrs);
    }
    if (refocus === "after") caretAfterAtom();
    else if (refocus === "atom") selectAtom();
  };
  useEffect(() => {
    if (!editing) return;
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    const caret = caretRef.current ?? input.value.length - 2;
    input.setSelectionRange(caret, caret);
  }, [editing]);
  if (editing) {
    return (
      <NodeViewWrapper as="span" className="mica-wikilink-wrap" contentEditable={false}>
        <input
          ref={inputRef}
          type="text"
          value={draft}
          aria-label={label}
          spellCheck={false}
          className={cn(
            wikilinkClass,
            "max-w-full rounded-[2px] bg-[color-mix(in_srgb,var(--link)_10%,transparent)] px-0.5 outline-none [field-sizing:content]",
          )}
          onChange={(event) => setDraft(event.target.value)}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          onBlur={() => settleEdit(true, null)}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Enter") {
              event.preventDefault();
              settleEdit(true, "after");
            } else if (event.key === "Escape") {
              event.preventDefault();
              settleEdit(false, "atom");
            }
          }}
        />
      </NodeViewWrapper>
    );
  }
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
          } else if (event.shiftKey || event.altKey) {
            // Selection gesture; ProseMirror already handled it.
          } else if (tapRef.current.touch) {
            // Touch editing first tap: select only (two-stage).
            selectAtom();
          } else {
            // Desktop editing plain click: edit the source inline.
            beginEdit(event);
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
