import { useRef } from "react";
import type { EditorHostRef } from "../host";
import { splitWikiInner, joinWiki } from "./shared";
import { Node, mergeAttributes } from "@tiptap/core";
import { cn } from "@/lib/utils";
import { wikilinkClass, wikilinkUnresolvedClass } from "@/lib/homeEditorClasses";
import { isNodeSelected, isTouchPointer, nodePos } from "../tapmodel";
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react";
import {
  decideElementClick,
  executeElementClick,
  type ElementClickContext,
  type ElementClickEvent,
} from "../elements/click";
import { selectElement } from "../elements/definition";
import type { WikiLinkAttrs } from "../elements/wiki-link/model";

export type { WikiLinkAttrs };

// ---------------------------------------------------------------- WikiLink
// Official Tiptap has no wikilink extension, so the atom node is
// hand-written; its display (this NodeView) and behaviour are
// Mica's own, declared in the element definition
// (elements/wiki-link: click "edit-first", editor popover).
//
// Click behaviour is the shared edit-first policy (elements/click),
// same as #tags and external links: a desktop plain click edits
// (the official Popover+Command note picker + display-name input,
// with source editing as a toggle inside it — the old expand-to-
// source inline input is gone). Clicking a note link while
// writing must never navigate away and lose the editing position;
// opening is explicit: Mod-click (Cmd/Ctrl), middle click, or the
// popover's Open button. Touch has no modifier, so it is
// two-stage: first tap selects the atom, second tap edits.
// Reading mode has no caret to protect, so a plain click/tap
// opens directly. Shift/Alt clicks are selection gestures and
// never navigate, in either mode.
export type WikiLinkClickEvent = ElementClickEvent;
export type WikiLinkClickContext = ElementClickContext;

/** Whether this click on a wikilink opens the note instead of
 *  editing it / selecting the atom. Thin wrapper over the shared
 *  edit-first executor. */
export function wikiLinkClickOpens(
  event: WikiLinkClickEvent,
  context: WikiLinkClickContext,
): boolean {
  return decideElementClick("edit-first", event, context) === "activate";
}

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
}: ReactNodeViewProps & { hostRef: EditorHostRef }) {
  const host = hostRef.current;
  const target = String(node.attrs.target ?? "");
  const label = String(node.attrs.alias || target);
  const unresolved = !host.vault.isWikiResolved(target);
  // Pointer kind + selection state at pointerdown: by click time
  // this click may already have selected the atom, so "second tap"
  // is only observable here (same reason as tapmodel's tracker).
  const tapRef = useRef({ touch: false, wasSelected: false });
  // A click only changes the selection; the toolbar/popover is
  // a function of the resulting element selection.
  const selectAtom = (origin: "edit" | "select") => {
    const pos = nodePos(getPos);
    if (pos === null) return;
    selectElement(editor, { from: pos, to: pos + node.nodeSize }, origin);
  };
  const runClick = (event: React.MouseEvent) =>
    executeElementClick(
      "edit-first",
      event,
      {
        readOnly: hostRef.current.session.readOnly,
        touch: tapRef.current.touch,
        wasSelected: tapRef.current.wasSelected,
      },
      {
        // Missing targets prompt before creating (host.openWiki);
        // that flow is unchanged.
        activate: () => hostRef.current.ui.openWiki(target, false),
        select: () => selectAtom("select"),
        edit: () => selectAtom("edit"),
      },
    );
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
          runClick(event);
        }}
        onAuxClick={(event) => {
          // Middle click never reaches onClick.
          if (event.button !== 1) return;
          if (runClick(event) === "activate") event.preventDefault();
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
