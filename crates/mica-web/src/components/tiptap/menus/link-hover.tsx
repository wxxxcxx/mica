// Hover toolbar for external (Markdown) links.
import { useEffect, useRef, useState } from "react";
import { type Editor } from "@tiptap/core";
import { tr, trCurrent } from "@/lib/i18n";
import { useTranslation } from "@/app/preferences";
import { useToast } from "@/lib/toast";
import {
  hoverToolbarAllowed,
  linkRangeAt,
  openClassifiedLink,
  type LinkRange,
} from "../linkhover";
import type { EditorHost } from "../host";
import { executeElementClick } from "../element-framework/click";
import { selectElement } from "../element-framework/definition";
import { linkElement } from "../elements/link";
import { ElementActionBar } from "../element-framework/ui";
import { tagElement } from "../elements/tag";
import { isTouchPointer } from "../tapmodel";
import { tagRangeAtSelection } from "../elements/tag/schema";

/**
 * Hover toolbar for external (Markdown) links: Open / Copy / Edit /
 * Remove, floating above the link as an overlay (no layout change).
 *
 * Click behaviour is the shared edit-first policy (elements/click),
 * same as wikilinks and #tags: a desktop plain click opens the
 * link editor popover (element-framework/overlay), Mod/middle click
 * and the Open button open the target, touch is two-stage (first
 * tap places the caret, second tap edits). Editing link text can
 * never navigate away by accident. Touch has no hover toolbar:
 * the tap model above still applies through the click listener.
 */
export function LinkHoverToolbar({
  editor,
  host,
  wrapRef,
}: {
  editor: Editor;
  host: EditorHost;
  wrapRef: { current: HTMLDivElement | null };
}) {
  const { lang } = useTranslation();
  const toast = useToast();
  const [target, setTarget] = useState<{
    range: LinkRange;
    top: number;
    left: number;
  } | null>(null);
  const hideTimer = useRef<number | null>(null);
  // Pointer kind + caret-inside-link at pointerdown, for the
  // touch two-stage decision (see elements/tag/schema.ts tracker).
  const tapRef = useRef({ touch: false, wasSelected: false, from: -1, to: -1 });
  const targetRef = useRef(target);
  targetRef.current = target;
  const hostRef = useRef(host);
  hostRef.current = host;

  useEffect(() => {
    let dom: HTMLElement;
    try {
      dom = editor.view.dom;
    } catch {
      return;
    }
    const anchorOf = (event: Event): HTMLAnchorElement | null => {
      const el = event.target as HTMLElement | null;
      const anchor = el?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor || !dom.contains(anchor)) return null;
      // Wiki links and card/image tools own their click behaviour.
      if (
        anchor.dataset.type === "wiki-link" ||
        anchor.classList.contains("wikilink") ||
        anchor.closest(".link-card, .mica-image-tools, .mica-link-card-tools")
      ) {
        return null;
      }
      return anchor;
    };
    const cancelHide = () => {
      if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
      hideTimer.current = null;
    };
    const scheduleHide = () => {
      cancelHide();
      hideTimer.current = window.setTimeout(() => setTarget(null), 280);
    };
    const showFor = (anchor: HTMLAnchorElement) => {
      const wrap = wrapRef.current;
      if (!wrap) return;
      // No hover toolbar over a live text selection (the selection
      // toolbar owns that state) and none for touch taps, whose
      // synthetic mouseover would pop this over the mobile Aa bar.
      if (
        !hoverToolbarAllowed({
          selectionEmpty: editor.state.selection.empty,
          finePointer: window.matchMedia("(hover: hover) and (pointer: fine)").matches,
        })
      ) {
        return;
      }
      let range: LinkRange | null = null;
      try {
        const pos = editor.view.posAtDOM(anchor, 0);
        range =
          linkRangeAt(editor.state.doc, pos + 1) ??
          linkRangeAt(editor.state.doc, pos);
      } catch {
        range = null;
      }
      // Fall back to the DOM href when the mark cannot be located
      // (range stays empty; Edit then refuses rather than guessing).
      const href = range?.href ?? anchor.getAttribute("href") ?? "";
      if (!href) return;
      const wrapRect = wrap.getBoundingClientRect();
      const rect = anchor.getBoundingClientRect();
      const top = rect.top - wrapRect.top - 40;
      const left = Math.max(
        0,
        Math.min(rect.left - wrapRect.left, Math.max(0, wrapRect.width - 320)),
      );
      cancelHide();
      setTarget({
        range: range ?? { from: -1, to: -1, href },
        top: top < -44 ? rect.bottom - wrapRect.top + 6 : top,
        left,
      });
    };
    const onMouseOver = (event: MouseEvent) => {
      const anchor = anchorOf(event);
      if (anchor) showFor(anchor);
    };
    const onMouseOut = (event: MouseEvent) => {
      const anchor = anchorOf(event);
      if (!anchor) return;
      const next = event.relatedTarget as HTMLElement | null;
      if (next && (anchor.contains(next) || next.closest?.(".mica-link-hover"))) {
        return;
      }
      scheduleHide();
    };
    const openHref = (href: string) => {
      openClassifiedLink(href, hostRef.current, () =>
        toast(
          trCurrent( "不支持的链接协议，未打开", "Unsupported link scheme; not opened"),
          "error",
        ),
      );
    };
    const rangeOfAnchor = (anchor: HTMLAnchorElement): LinkRange | null => {
      try {
        const pos = editor.view.posAtDOM(anchor, 0);
        return linkRangeAt(editor.state.doc, pos + 1) ?? linkRangeAt(editor.state.doc, pos);
      } catch {
        return null;
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      const anchor = anchorOf(event);
      const range = anchor ? rangeOfAnchor(anchor) : null;
      const { selection } = editor.state;
      tapRef.current = {
        touch: isTouchPointer(event),
        wasSelected: Boolean(
          range &&
            selection.from >= range.from &&
            selection.to <= range.to &&
            (selection.from > range.from || selection.to > selection.from),
        ),
        from: range?.from ?? -1,
        to: range?.to ?? -1,
      };
    };
    const runClick = (event: MouseEvent, anchor: HTMLAnchorElement) => {
      const range = rangeOfAnchor(anchor);
      return executeElementClick(
        "edit-first",
        event,
        {
          readOnly: hostRef.current.session.readOnly,
          touch: tapRef.current.touch,
          wasSelected: Boolean(
            range &&
              tapRef.current.wasSelected &&
              tapRef.current.from === range.from &&
              tapRef.current.to === range.to,
          ),
          // A drag-select ending on the link leaves a live text
          // selection; that gesture belongs to selection, not edit.
          selectionGesture: !editor.state.selection.empty &&
            editor.state.selection.to - editor.state.selection.from > 0 &&
            !(range && editor.state.selection.from === range.from && editor.state.selection.to === range.to && tapRef.current.touch),
        },
        {
          activate: () => openHref(anchor.getAttribute("href") ?? ""),
          // Click only changes the selection (exact link range =
          // element); toolbar/popover derive from it.
          edit: () => {
            if (!range) return;
            setTarget(null);
            selectElement(editor, range, "edit");
          },
          select: () => {
            if (!range) return;
            selectElement(editor, range, "select");
          },
        },
      );
    };
    const onClick = (event: MouseEvent) => {
      const anchor = anchorOf(event);
      if (!anchor) return;
      // The editor is contentEditable, but never let the anchor's
      // own navigation fire: plain click edits, Mod-click opens.
      event.preventDefault();
      if (runClick(event, anchor) === "activate") event.stopPropagation();
    };
    const onAuxClick = (event: MouseEvent) => {
      const anchor = anchorOf(event);
      if (!anchor || event.button !== 1) return;
      event.preventDefault();
      runClick(event, anchor);
    };
    const onScroll = () => {
      setTarget(null);
    };
    const onTransaction = () => {
      const current = targetRef.current;
      if (!current) return;
      // Selecting text (drag, double-click, keyboard) hands the
      // surface to the selection toolbar; two toolbars over the
      // same link is the overlap AFFiNE's flag model prevents.
      if (!editor.state.selection.empty) {
        setTarget(null);
        return;
      }
      if (current.range.from < 0) return;
      const range = linkRangeAt(editor.state.doc, current.range.from + 1);
      if (!range || range.href !== current.range.href) {
        setTarget(null);
      }
    };
    dom.addEventListener("mouseover", onMouseOver);
    dom.addEventListener("mouseout", onMouseOut);
    dom.addEventListener("pointerdown", onPointerDown);
    dom.addEventListener("click", onClick);
    dom.addEventListener("auxclick", onAuxClick);
    document.addEventListener("scroll", onScroll, true);
    editor.on("transaction", onTransaction);
    return () => {
      dom.removeEventListener("mouseover", onMouseOver);
      dom.removeEventListener("mouseout", onMouseOut);
      dom.removeEventListener("pointerdown", onPointerDown);
      dom.removeEventListener("click", onClick);
      dom.removeEventListener("auxclick", onAuxClick);
      document.removeEventListener("scroll", onScroll, true);
      editor.off("transaction", onTransaction);
      cancelHide();
    };
  }, [editor, wrapRef]);

  if (!target) return null;
  const { range } = target;
  const ctx = {
    editor, host, blocks: [], surface: "inline" as const,
    range: { from: range.from, to: range.to },
  };
  return (
    <div
      className="mica-link-hover"
      style={{ top: target.top, left: target.left }}
      onMouseEnter={() => {
        if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
        hideTimer.current = null;
      }}
      onMouseLeave={() => {
        setTarget(null);
      }}
    >
      <ElementActionBar
        ctx={ctx}
        actions={linkElement.actions?.(ctx) ?? []}
        onRun={() => setTarget(null)}
        label={tr(lang, "链接操作", "Link actions")}
        leading={
          <span className="mica-link-hover-href" title={range.href}>
            {range.href}
          </span>
        }
      />
    </div>
  );
}

/**
 * Hover toolbar for inline #tags, the tag counterpart of the link
 * hover toolbar above: plain click opens the tag editor popover,
 * so the explicit search-open and an Edit shortcut live here, on
 * Mod/middle click, and on the selection toolbar. Editing only —
 * reading mode opens the search on a plain click and needs no
 * toolbar. Touch has no hover: the two-stage tap edits instead.
 */
export function TagHoverToolbar({
  editor,
  host,
  wrapRef,
}: {
  editor: Editor;
  host: EditorHost;
  wrapRef: { current: HTMLDivElement | null };
}) {
  const { lang } = useTranslation();
  const [target, setTarget] = useState<{
    tag: string;
    range: { from: number; to: number } | null;
    top: number;
    left: number;
  } | null>(null);
  const hideTimer = useRef<number | null>(null);
  const hostRef = useRef(host);
  hostRef.current = host;

  useEffect(() => {
    let dom: HTMLElement;
    try {
      dom = editor.view.dom;
    } catch {
      return;
    }
    const tagOf = (event: Event): HTMLElement | null => {
      const el = event.target as HTMLElement | null;
      const tagEl = el?.closest?.("[data-tag]") as HTMLElement | null;
      return tagEl && dom.contains(tagEl) ? tagEl : null;
    };
    const cancelHide = () => {
      if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
      hideTimer.current = null;
    };
    const scheduleHide = () => {
      cancelHide();
      hideTimer.current = window.setTimeout(() => setTarget(null), 280);
    };
    const onMouseOver = (event: MouseEvent) => {
      const tagEl = tagOf(event);
      const wrap = wrapRef.current;
      if (!tagEl || !wrap) return;
      const tag = tagEl.getAttribute("data-tag") ?? "";
      if (!tag) return;
      const wrapRect = wrap.getBoundingClientRect();
      const rect = tagEl.getBoundingClientRect();
      const top = rect.top - wrapRect.top - 40;
      let range: { from: number; to: number } | null = null;
      try {
        const pos = editor.view.posAtDOM(tagEl, 0);
        range = tagRangeAtSelection(editor.state.doc, pos + 1, pos + 1);
      } catch {
        range = null;
      }
      cancelHide();
      setTarget({
        tag,
        range,
        top: top < -44 ? rect.bottom - wrapRect.top + 6 : top,
        left: Math.max(0, Math.min(rect.left - wrapRect.left, Math.max(0, wrapRect.width - 320))),
      });
    };
    const onMouseOut = (event: MouseEvent) => {
      if (!tagOf(event)) return;
      const next = event.relatedTarget as HTMLElement | null;
      if (next && next.closest?.(".mica-tag-hover")) return;
      scheduleHide();
    };
    const onScroll = () => setTarget(null);
    dom.addEventListener("mouseover", onMouseOver);
    dom.addEventListener("mouseout", onMouseOut);
    document.addEventListener("scroll", onScroll, true);
    return () => {
      dom.removeEventListener("mouseover", onMouseOver);
      dom.removeEventListener("mouseout", onMouseOut);
      document.removeEventListener("scroll", onScroll, true);
      cancelHide();
    };
  }, [editor, wrapRef]);

  if (!target) return null;
  const ctx = {
    editor, host, blocks: [], surface: "inline" as const,
    range: target.range ?? { from: -1, to: -1 },
  };
  return (
    <div
      className="mica-link-hover mica-tag-hover"
      style={{ top: target.top, left: target.left }}
      onMouseEnter={() => {
        if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
        hideTimer.current = null;
      }}
      onMouseLeave={() => setTarget(null)}
    >
      <ElementActionBar
        ctx={ctx}
        actions={tagElement.actions?.(ctx) ?? []}
        onRun={() => setTarget(null)}
        label={tr(lang, "标签操作", "Tag actions")}
        leading={
          <span className="mica-link-hover-href" title={`#${target.tag}`}>
            #{target.tag}
          </span>
        }
      />
    </div>
  );
}
