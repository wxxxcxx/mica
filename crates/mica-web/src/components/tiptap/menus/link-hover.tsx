// Hover toolbar for external (Markdown) links.
import { useEffect, useRef, useState } from "react";
import { type Editor } from "@tiptap/core";
import { Copy, ExternalLink, Hash, Pencil, Unlink } from "lucide-react";
import { tr, trCurrent } from "@/lib/i18n";
import { useTranslation } from "@/app/preferences";
import { useToast } from "@/lib/toast";
import { normalizeLinkHref } from "@/lib/linkSafety";
import {
  hoverToolbarAllowed,
  linkClickOpens,
  linkOpenAction,
  linkRangeAt,
  mergedLinkAttrs,
  type LinkRange,
} from "../linkhover";
import type { EditorHost } from "../host";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { TipButton } from "../official";
import { copyText, selectOnceRef } from "./shared";

/**
 * Hover toolbar for external (Markdown) links: Open / Copy / Edit /
 * Remove, floating above the link as an overlay (no layout change).
 *
 * Click policy (see linkhover.ts): plain click only places the
 * caret — editing link text must never navigate away — while
 * Mod-click, middle click and the Open button open the target in a
 * new tab. AFFiNE opens on plain click; Mica trades that for a
 * click that cannot lose the editing position. Touch has no hover:
 * tapping a link places the caret and the mobile Aa bar edits it.
 */
/** Explicit open (Mod/middle click, Open button) by href class:
 *  external and note targets open in a new tab, relative assets go
 *  through the vault asset resolver, fragments stay put, unsafe
 *  schemes toast. See linkOpenAction. */
function openClassified(href: string, host: EditorHost, onUnsafe: () => void) {
  const action = linkOpenAction(href);
  if (action.kind === "unsafe") {
    onUnsafe();
    return;
  }
  if (action.kind === "inert") return;
  const url =
    action.kind === "asset" ? host.vault.resolveAssetUrl(action.href) : action.href;
  window.open(url, "_blank", "noopener,noreferrer");
}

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
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const hideTimer = useRef<number | null>(null);
  const editingRef = useRef(false);
  editingRef.current = editing;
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
      if (editingRef.current) return;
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
      openClassified(href, hostRef.current, () =>
        toast(
          trCurrent( "不支持的链接协议，未打开", "Unsupported link scheme; not opened"),
          "error",
        ),
      );
    };
    const onClick = (event: MouseEvent) => {
      const anchor = anchorOf(event);
      if (!anchor) return;
      // The editor is contentEditable, but never let the anchor's
      // own navigation fire: plain click = caret, Mod-click = open.
      event.preventDefault();
      if (linkClickOpens(event)) {
        event.stopPropagation();
        openHref(anchor.getAttribute("href") ?? "");
      }
    };
    const onAuxClick = (event: MouseEvent) => {
      const anchor = anchorOf(event);
      if (!anchor || event.button !== 1) return;
      event.preventDefault();
      openHref(anchor.getAttribute("href") ?? "");
    };
    const onScroll = () => {
      if (!editingRef.current) setTarget(null);
    };
    const onTransaction = () => {
      const current = targetRef.current;
      if (!current) return;
      // Selecting text (drag, double-click, keyboard) hands the
      // surface to the selection toolbar; two toolbars over the
      // same link is the overlap AFFiNE's flag model prevents.
      if (!editor.state.selection.empty && !editingRef.current) {
        setTarget(null);
        return;
      }
      if (current.range.from < 0) return;
      const range = linkRangeAt(editor.state.doc, current.range.from + 1);
      if (!range || range.href !== current.range.href) {
        if (!editingRef.current) setTarget(null);
      }
    };
    dom.addEventListener("mouseover", onMouseOver);
    dom.addEventListener("mouseout", onMouseOut);
    dom.addEventListener("click", onClick);
    dom.addEventListener("auxclick", onAuxClick);
    document.addEventListener("scroll", onScroll, true);
    editor.on("transaction", onTransaction);
    return () => {
      dom.removeEventListener("mouseover", onMouseOver);
      dom.removeEventListener("mouseout", onMouseOut);
      dom.removeEventListener("click", onClick);
      dom.removeEventListener("auxclick", onAuxClick);
      document.removeEventListener("scroll", onScroll, true);
      editor.off("transaction", onTransaction);
      cancelHide();
    };
  }, [editor, wrapRef]);

  if (!target) return null;
  const { range } = target;
  const close = () => {
    setEditing(false);
    setTarget(null);
  };
  // Cancelling the inline edit returns focus to the editor at the
  // caret it had; without this the input unmounts and keyboard
  // input goes to <body> until the user clicks back in.
  const cancelEdit = () => {
    close();
    editor.view.focus();
  };
  const applyEdit = () => {
    const href = normalizeLinkHref(draft);
    if (!href) {
      if (draft.trim()) {
        toast(
          tr(lang, "不支持的链接协议", "Unsupported link scheme"),
          "error",
        );
      }
      return;
    }
    // Re-validate the range still carries the same link.
    const now = range.from >= 0 ? linkRangeAt(editor.state.doc, range.from + 1) : null;
    if (!now || now.href !== range.href || now.from !== range.from || now.to !== range.to) {
      toast(
        tr(lang, "链接已变化，未修改", "Link changed; not edited"),
        "error",
      );
      close();
      return;
    }
    const markType = editor.schema.marks.link;
    // Preserve the mark's other attrs (title/target/rel): replacing
    // the mark with a bare { href } silently dropped the title the
    // Markdown file carried.
    const existing = editor.state.doc
      .resolve(now.from)
      .nodeAfter?.marks.find((entry) => entry.type === markType)?.attrs;
    const trx = editor.state.tr
      .removeMark(now.from, now.to, markType)
      .addMark(now.from, now.to, markType.create(mergedLinkAttrs(existing, href)));
    editor.view.dispatch(trx);
    editor.view.focus();
    close();
  };
  const removeLink = () => {
    const now = range.from >= 0 ? linkRangeAt(editor.state.doc, range.from + 1) : null;
    if (now && now.href === range.href) {
      editor.view.dispatch(
        editor.state.tr.removeMark(now.from, now.to, editor.schema.marks.link),
      );
      editor.view.focus();
    }
    close();
  };
  return (
    <div
      className="mica-link-hover"
      role="toolbar"
      aria-label={tr(lang, "链接操作", "Link actions")}
      style={{ top: target.top, left: target.left }}
      onMouseEnter={() => {
        if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
        hideTimer.current = null;
      }}
      onMouseLeave={() => {
        if (!editing) setTarget(null);
      }}
      onMouseDown={(event) => {
        if (!(event.target as HTMLElement).closest("input")) {
          event.preventDefault();
        }
      }}
    >
      {editing ? (
        <>
          <Input
            autoFocus
            ref={selectOnceRef}
            value={draft}
            className="h-8 w-56"
            placeholder={tr(lang, "链接 URL", "Link URL")}
            aria-label={tr(lang, "链接 URL", "Link URL")}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") applyEdit();
              else if (event.key === "Escape") cancelEdit();
              else return;
              event.preventDefault();
              event.stopPropagation();
            }}
          />
          <Button type="button" variant="ghost" size="xs" onClick={applyEdit}>
            {tr(lang, "确定", "Apply")}
          </Button>
          <Button type="button" variant="ghost" size="xs" onClick={cancelEdit}>
            {tr(lang, "取消", "Cancel")}
          </Button>
        </>
      ) : (
        <>
          <span className="mica-link-hover-href" title={range.href}>
            {range.href}
          </span>
          <TipButton
            label={tr(lang, "打开链接 (Cmd/Ctrl+点击)", "Open link (Cmd/Ctrl+click)")}
            className="size-8"
            disabled={
              linkOpenAction(range.href).kind === "inert" ||
              linkOpenAction(range.href).kind === "unsafe"
            }
            onClick={() =>
              openClassified(range.href, host, () =>
                toast(
                  tr(lang, "不支持的链接协议，未打开", "Unsupported link scheme; not opened"),
                  "error",
                ),
              )
            }
          >
            <ExternalLink className="size-4" />
          </TipButton>
          <TipButton
            label={tr(lang, "复制链接", "Copy link")}
            className="size-8"
            onClick={() => void copyText(range.href)}
          >
            <Copy className="size-4" />
          </TipButton>
          <TipButton
            label={tr(lang, "编辑链接", "Edit link")}
            className="size-8"
            disabled={range.from < 0}
            onClick={() => {
              setDraft(range.href);
              setEditing(true);
            }}
          >
            <Pencil className="size-4" />
          </TipButton>
          <TipButton
            label={tr(lang, "移除链接", "Remove link")}
            className="size-8"
            disabled={range.from < 0}
            onClick={removeLink}
          >
            <Unlink className="size-4" />
          </TipButton>
        </>
      )}
    </div>
  );
}

/**
 * Hover toolbar for inline #tags, the tag counterpart of the link
 * hover toolbar above: plain click only places the caret (the tag
 * is editable text), so the explicit open lives here, on Mod/middle
 * click, and on the selection toolbar. Editing only — reading mode
 * opens the search on a plain click and needs no toolbar. Touch has
 * no hover: the mobile Aa bar carries the same open.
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
  const [target, setTarget] = useState<{ tag: string; top: number; left: number } | null>(null);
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
      cancelHide();
      setTarget({
        tag,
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
  return (
    <div
      className="mica-link-hover mica-tag-hover"
      role="toolbar"
      aria-label={tr(lang, "标签操作", "Tag actions")}
      style={{ top: target.top, left: target.left }}
      onMouseEnter={() => {
        if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
        hideTimer.current = null;
      }}
      onMouseLeave={() => setTarget(null)}
      onMouseDown={(event) => event.preventDefault()}
    >
      <span className="mica-link-hover-href" title={`#${target.tag}`}>
        #{target.tag}
      </span>
      <TipButton
        label={tr(lang, "打开标签搜索 (Cmd/Ctrl+点击)", "Open tag search (Cmd/Ctrl+click)")}
        className="size-8"
        onClick={() => {
          setTarget(null);
          hostRef.current.ui.openTag(target.tag);
        }}
      >
        <Hash className="size-4" />
      </TipButton>
    </div>
  );
}
