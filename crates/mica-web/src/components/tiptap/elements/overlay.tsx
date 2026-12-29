// Element overlay: the two surfaces a selected element gets,
// both pure functions of the selection and the registry —
// the action toolbar (touch first tap, keyboard selection) and
// the editor popover (edit click, Edit action). The popover is
// the official shadcn Popover shell; the element's definition
// supplies the body, this file supplies anchoring, range
// tracking and focus return. It holds no draft: bodies derive
// everything from the document range, and a stale request
// (element edited away, note switched) renders nothing.
import { useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection, type Transaction } from "@tiptap/pm/state";
import { tr } from "@/lib/i18n";
import { useTranslation } from "@/app/preferences";
import { Button } from "../../ui/button";
import { Popover, PopoverAnchor, PopoverContent } from "../../ui/popover";
import type { EditorHost } from "../host";
import { MotionIn, TipButton } from "../official";
import { elementAtSelection, elementForType } from "./index";
import {
  ELEMENT_EDIT_EVENT,
  ELEMENT_SELECTION_ORIGIN,
  actionLabel,
  type ElementAction,
  type ElementContext,
  type ElementEditRequest,
  type ElementEditorClose,
  type ElementEditorContext,
  type ElementSelectionOrigin,
} from "./definition";

/** One action row: definition actions in, official buttons out.
 *  Shared by the selection toolbar and the hover toolbars. */
export function ElementActionBar({
  ctx,
  actions,
  label,
  showLabels = false,
  leading,
  onRun,
}: {
  ctx: ElementContext;
  actions: ElementAction[];
  label: string;
  /** Text next to icons (touch, where tooltips never show). */
  showLabels?: boolean;
  leading?: React.ReactNode;
  onRun?: () => void;
}) {
  const { lang } = useTranslation();
  const visible = actions.filter((action) => action.visible?.(ctx) ?? true);
  if (!visible.length && !leading) return null;
  return (
    <div
      role="toolbar"
      aria-label={label}
      className="flex items-center gap-0.5"
      onMouseDown={(event) => {
        // Keep the editor selection the toolbar is a function of.
        if (!(event.target as HTMLElement).closest("input")) {
          event.preventDefault();
        }
      }}
    >
      {leading}
      {visible.map((action) => {
        const Icon = action.icon;
        const actionText = actionLabel(action, ctx);
        const text = tr(lang, actionText.zh, actionText.en);
        const run = () => {
          onRun?.();
          action.run?.(ctx);
        };
        return showLabels ? (
          <Button
            key={action.id}
            type="button"
            variant="ghost"
            size="xs"
            className="transition-transform motion-safe:active:scale-95"
            onClick={run}
          >
            {Icon && <Icon className="size-3.5" />}
            {text}
          </Button>
        ) : (
          <TipButton key={action.id} label={text} className="size-8" onClick={run}>
            {Icon && <Icon className="size-4" />}
          </TipButton>
        );
      })}
    </div>
  );
}

type OpenRequest = ElementEditRequest & { id: number };

export function ElementOverlay({ editor, host }: { editor: Editor; host: EditorHost }) {
  const { lang } = useTranslation();
  const [request, setRequest] = useState<OpenRequest | null>(null);
  const [, setTick] = useState(0);
  const requestRef = useRef(request);
  requestRef.current = request;
  const outsideRef = useRef(false);
  const idRef = useRef(0);
  const open = (detail: ElementEditRequest) => {
    outsideRef.current = false;
    idRef.current += 1;
    setRequest({ ...detail, id: idRef.current });
  };

  useEffect(() => {
    const onRequest = (event: Event) => {
      const detail = (event as CustomEvent<ElementEditRequest>).detail;
      if (detail) open(detail);
    };
    const bump = () => setTick((tick) => tick + 1);
    const onTransaction = ({ transaction }: { transaction: Transaction }) => {
      const origin = transaction.getMeta(ELEMENT_SELECTION_ORIGIN) as
        | ElementSelectionOrigin
        | undefined;
      if (origin === "edit") {
        // The click only changed the selection; the popover is
        // this selection's surface for an edit-origin click.
        const found = elementAtSelection(editor.state);
        if (found?.element.editor) {
          open({ type: found.element.type, range: found.range });
        }
      } else if (transaction.docChanged && requestRef.current) {
        // Keep the range glued to its element while open, so an
        // edit elsewhere cannot make the popover commit into the
        // wrong element (model builders re-validate too).
        setRequest((current) =>
          current
            ? {
                ...current,
                range: {
                  from: transaction.mapping.map(current.range.from, -1),
                  to: transaction.mapping.map(current.range.to, 1),
                },
              }
            : current,
        );
      }
      bump();
    };
    // This overlay can mount before EditorContent creates the view
    // (editor instance exists, view.dom throws until mount): bind on
    // the mount event in that case instead of crashing the tree.
    let editorDom: HTMLElement | null = null;
    const bindEditorDom = () => {
      if (editorDom) return;
      try {
        editorDom = editor.view.dom;
      } catch {
        return;
      }
      editorDom.addEventListener(ELEMENT_EDIT_EVENT, onRequest);
    };
    bindEditorDom();
    if (!editorDom) editor.on("mount", bindEditorDom);
    editor.on("transaction", onTransaction);
    editor.on("selectionUpdate", bump);
    editor.on("focus", bump);
    editor.on("blur", bump);
    window.addEventListener("resize", bump);
    document.addEventListener("scroll", bump, true);
    return () => {
      editor.off("mount", bindEditorDom);
      editorDom?.removeEventListener(ELEMENT_EDIT_EVENT, onRequest);
      editor.off("transaction", onTransaction);
      editor.off("selectionUpdate", bump);
      editor.off("focus", bump);
      editor.off("blur", bump);
      window.removeEventListener("resize", bump);
      document.removeEventListener("scroll", bump, true);
    };
  }, [editor]);

  if (host.session.readOnly || editor.isDestroyed) return null;

  const anchorOf = (range: { from: number; to: number }) => {
    try {
      const start = editor.view.coordsAtPos(range.from);
      const end = editor.view.coordsAtPos(range.to);
      return {
        left: Math.min(start.left, end.left),
        top: Math.min(start.top, end.top),
        bottom: Math.max(start.bottom, end.bottom),
        width: Math.max(1, Math.abs(end.right - start.left)),
        height: Math.max(1, Math.max(start.bottom, end.bottom) - Math.min(start.top, end.top)),
      };
    } catch {
      return null;
    }
  };

  // Editor popover.
  if (request) {
    const element = elementForType(request.type);
    const EditorComponent = element?.editor;
    const found = element?.at?.(editor.state, request.range.from);
    if (!element || !EditorComponent || !found || found.to !== request.range.to) {
      return null;
    }
    const anchor = anchorOf(request.range);
    if (!anchor) return null;
    const ctx: ElementEditorContext = {
      editor, host, blocks: [], surface: "inline", range: request.range,
    };
    const close: ElementEditorClose = (options = {}) => {
      const current = requestRef.current;
      if (!current) return;
      setRequest(null);
      const focus = options.focus ?? "element";
      if (focus === "none" || editor.isDestroyed) return;
      // After the popover unmounts, or Radix focus restoration
      // would win over the caret placed here.
      window.setTimeout(() => {
        if (editor.isDestroyed) return;
        const { doc } = editor.state;
        const from = Math.max(0, Math.min(current.range.from, doc.content.size));
        // Re-derive the element's current end: a commit may have
        // changed its length after this closure captured the range.
        const elementEnd = Math.min(
          elementForType(current.type)?.at?.(editor.state, from)?.to ?? current.range.to,
          doc.content.size,
        );
        const node = doc.nodeAt(from);
        const selection =
          focus === "element" && node?.isInline && from + node.nodeSize === elementEnd
            ? NodeSelection.create(doc, from)
            : TextSelection.near(
                doc.resolve(
                  focus === "after"
                    ? elementEnd
                    : Math.min(from + 1, doc.content.size),
                ),
                focus === "after" ? 1 : -1,
              );
        editor.view.dispatch(editor.state.tr.setSelection(selection));
        editor.view.focus();
      }, 0);
    };
    return (
      <Popover
        open
        onOpenChange={(isOpen) => {
          if (isOpen) return;
          // Escape cancels back onto the element; an outside
          // click keeps whatever focus that click established.
          close({ focus: outsideRef.current ? "none" : "element" });
          outsideRef.current = false;
        }}
      >
        <PopoverAnchor asChild>
          <span
            aria-hidden="true"
            style={{
              position: "fixed",
              left: anchor.left,
              top: anchor.top,
              width: anchor.width,
              height: anchor.height,
              pointerEvents: "none",
            }}
          />
        </PopoverAnchor>
        <PopoverContent
          align="start"
          side="bottom"
          sideOffset={6}
          collisionPadding={12}
          aria-label={lang === "zh" ? element.label.zh : element.label.en}
          className="mica-element-editor-popover w-80 max-w-[calc(100vw-24px)] overflow-hidden p-0"
          onCloseAutoFocus={(event) => event.preventDefault()}
          onInteractOutside={() => {
            outsideRef.current = true;
          }}
        >
          <MotionIn>
            <EditorComponent key={request.id} ctx={ctx} close={close} />
          </MotionIn>
        </PopoverContent>
      </Popover>
    );
  }

  // Selection action toolbar.
  if (!editor.isFocused) return null;
  const found = elementAtSelection(editor.state);
  if (!found) return null;
  const anchor = anchorOf(found.range);
  if (!anchor) return null;
  const ctx: ElementContext = {
    editor, host, blocks: [], surface: "inline", range: found.range,
  };
  let top = anchor.top - 46;
  if (top < 8) top = anchor.bottom + 6;
  const left = Math.max(8, Math.min(anchor.left, Math.max(8, window.innerWidth - 340)));
  return (
    <div className="mica-element-selection-toolbar" style={{ top, left }}>
      <MotionIn>
        <ElementActionBar
          ctx={ctx}
          actions={found.element.actions?.(ctx) ?? []}
          label={tr(
            lang,
            `${found.element.label.zh}操作`,
            `${found.element.label.en} actions`,
          )}
          showLabels
        />
      </MotionIn>
    </div>
  );
}
