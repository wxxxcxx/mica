import { useTapTracker } from "../../tapmodel";
import { useReadOnlyTick } from "../../extensions/readOnlyGuard";
import type { EditorHostRef } from "../../host";
import { tr } from "@/lib/i18n";
import { normalizeLinkCardUrl } from "@/lib/linkSafety";
import { useTranslation } from "@/app/preferences";
import { Node, mergeAttributes } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react";
import { ExternalLink } from "lucide-react";
import { useRef, useState } from "react";

// ---------------------------------------------------------------- link card
function LinkCardView({ node, updateAttributes, hostRef, editor, getPos, selected }: ReactNodeViewProps & { hostRef: EditorHostRef }) {
  useReadOnlyTick(editor);
  const host = hostRef.current;
  const { lang } = useTranslation();
  const url = String(node.attrs.url ?? "");
  const title = String(node.attrs.title ?? "");
  const [editing, setEditing] = useState(!url);  let domain = url;
  try { domain = new URL(url).hostname.replace(/^www\./, ""); } catch { /* keep raw */ }
  const tap = useTapTracker(editor, getPos);
  // Escape cancels the edit: closing unmounts the inputs and the
  // blur that fires would otherwise save the cancelled value.
  const cancelledRef = useRef(false);
  const openEditing = () => {
    cancelledRef.current = false;
    setEditing(true);
  };
  const commitUrl = (raw: string): boolean => {
    const next = normalizeLinkCardUrl(raw);
    if (!next) return false;
    updateAttributes({ url: next });
    setEditing(false);
    return true;
  };
  const inputKeys = (commit: (value: string) => void) => (e: React.KeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation();
    if (e.key === "Enter") {
      e.preventDefault();
      commit(e.currentTarget.value);
    } else if (e.key === "Escape") {
      e.preventDefault();
      cancelledRef.current = true;
      setEditing(false);
    }
  };
  return (
    <NodeViewWrapper
      className="mica-link-card-wrap"
      data-selected={selected || undefined}
      onPointerDown={tap.onPointerDown}
      onMouseDown={tap.onMouseDown}
      onClick={(event: React.MouseEvent<HTMLElement>) => {
        // Edit/open buttons and the edit inputs are their own
        // entries; the card body follows the tap model.
        if ((event.target as HTMLElement).closest("button, a, input")) return;
        if (host.session.readOnly) {
          if (url) window.open(url, "_blank", "noopener,noreferrer");
          return;
        }
        const decision = tap.decision("linkCard");
        if (decision === "select") tap.select();
        else if (decision === "edit") openEditing();
      }}
    >
      <span className="link-card" contentEditable={false}>
        <span className="link-card-avatar" aria-hidden="true">{(domain || "?").slice(0, 1).toUpperCase()}</span>
        <span className="link-card-body">
          <span className="link-card-title">{title || domain || tr(lang, "链接卡片", "Link card")}</span>
          <span className="link-card-domain">{domain || tr(lang, "粘贴链接地址", "Paste a link URL")}</span>        </span>
        <span className="mica-link-card-tools">
          {!host.session.readOnly && (
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => (editing ? setEditing(false) : openEditing())}>
              {tr(lang, "编辑", "Edit")}
            </button>
          )}
          {url && (
            <a href={url} target="_blank" rel="noopener noreferrer" aria-label={tr(lang, "打开链接", "Open link")}>
              <ExternalLink className="size-4 link-card-open" aria-hidden="true" />
            </a>
          )}
        </span>
      </span>
      {editing && !host.session.readOnly && (
        <span className="mica-link-card-edit" contentEditable={false}>
          <input
            defaultValue={title}
            placeholder={tr(lang, "标题", "Title")}
            aria-label={tr(lang, "链接标题", "Link title")}
            onBlur={(e) => {
              if (!cancelledRef.current) {
                updateAttributes({ title: e.target.value.trim(), bare: false });
              }
            }}
            onKeyDown={inputKeys((value) => {
              updateAttributes({ title: value.trim(), bare: false });
              setEditing(false);
            })}
            onMouseDown={(e) => e.stopPropagation()}
          />
          <input
            defaultValue={url}
            autoFocus={!url}
            placeholder={tr(lang, "粘贴链接地址 https://…", "Paste link URL https://…")}            aria-label="URL"
            onBlur={(e) => { if (!cancelledRef.current) commitUrl(e.target.value); }}
            onKeyDown={inputKeys((value) => { commitUrl(value); })}
            onMouseDown={(e) => e.stopPropagation()}
          />
        </span>
      )}
    </NodeViewWrapper>
  );
}

export function makeLinkCard(hostRef: EditorHostRef) {
  return Node.create({
    name: "linkCard",
    group: "block",
    atom: true,
    priority: 900,
    addAttributes() {
      return { url: { default: "" }, title: { default: "" }, bare: { default: false } };
    },
    parseHTML() { return [{ tag: 'div[data-type="link-card"]' }]; },
    renderHTML({ node, HTMLAttributes }) {
      return ["div", mergeAttributes(HTMLAttributes, { "data-type": "link-card" }),
        String(node.attrs.title || node.attrs.url)];
    },
    addNodeView() {
      return ReactNodeViewRenderer((props) => <LinkCardView {...props} hostRef={hostRef} />);
    },
    markdownTokenizer: {
      name: "linkCard",
      level: "block",
      start: (src: string) => src.search(/^(?:\[[^\]\n]+\]\(https?:\/\/|https?:\/\/)/m),
      tokenize(src: string) {
        const link = /^\[([^\]\n*_`]+)\]\((https?:\/\/[^)\s]+)\)[ \t]*(?:\n|$)/.exec(src);
        if (link) {
          return { type: "linkCard", raw: link[0].replace(/\n$/, ""), title: link[1].trim(), url: link[2], bare: false };
        }
        const bare = /^(https?:\/\/[^\s]+)[ \t]*(?:\n|$)/.exec(src);
        if (bare) {
          return { type: "linkCard", raw: bare[0].replace(/\n$/, ""), title: "", url: bare[1], bare: true };
        }
        return undefined;
      },
    },
    parseMarkdown(token: Record<string, unknown>) {
      return { type: "linkCard", attrs: { url: token.url, title: token.title, bare: token.bare } };
    },
    renderMarkdown(node) {
      const { url, title, bare } = node.attrs ?? {};
      return bare || !title ? String(url ?? "") : `[${title}](${url})`;
    },
  });
}
