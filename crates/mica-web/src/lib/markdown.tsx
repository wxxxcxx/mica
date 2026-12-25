import type { ReactNode } from "react";
import { encodePath } from "./api";
import { formatMath } from "./math";
import { Lens } from "@/components/ui";

export function stripFrontmatter(content: string): string {
  if (content.startsWith("---")) {
    const end = content.indexOf("\n---", 3);
    if (end !== -1) {
      let offset = end + 4;
      if (content[offset] === "\r") offset += 1;
      if (content[offset] === "\n") offset += 1;
      return content.slice(offset);
    }
  }
  if (content.startsWith("+++")) {
    const end = content.indexOf("\n+++", 3);
    if (end !== -1) {
      let offset = end + 4;
      if (content[offset] === "\r") offset += 1;
      if (content[offset] === "\n") offset += 1;
      return content.slice(offset);
    }
  }
  if (content.startsWith("{")) {
    const end = content.indexOf("\n}\n");
    if (end !== -1) return content.slice(end + 3);
  }
  return content;
}

export function splitBlocks(body: string): string[] {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const blocks: string[] = [];
  let current: string[] = [];
  let inFence = false;
  let fence = "";
  const flush = () => {
    const text = current.join("\n").trim();
    if (text) blocks.push(text);
    current = [];
  };
  for (const line of lines) {
    const trimmed = line.trimStart();
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      const marker = trimmed.slice(0, 3);
      if (!inFence) {
        inFence = true;
        fence = marker;
      } else if (marker === fence) {
        inFence = false;
      }
      current.push(line);
      if (!inFence) flush();
      continue;
    }
    if (inFence) {
      current.push(line);
      continue;
    }
    if (line.trim() === "") {
      flush();
    } else {
      current.push(line);
    }
  }
  flush();
  return blocks;
}

export function joinBlocks(blocks: string[]): string {
  const cleaned = blocks.map((block) => block.trim()).filter((block) => block.length > 0);
  if (cleaned.length === 0) return "";
  return `${cleaned.join("\n\n")}\n`;
}

export function isTaskLine(line: string): { checked: boolean; text: string; level: number } | null {
  const match = line.match(/^(\s*)[-*+]\s+\[([ xX])\]\s+(.*)$/);
  if (!match) return null;
  const width = match[1].replace(/\t/g, "    ").length;
  return {
    checked: match[2].toLowerCase() === "x",
    text: match[3],
    level: Math.min(5, Math.floor(width / 2)),
  };
}

export function taskCountBefore(blocks: string[], blockIndex: number): number {
  let count = 0;
  for (let i = 0; i < blockIndex; i += 1) {
    for (const line of blocks[i].split("\n")) {
      if (isTaskLine(line)) count += 1;
    }
  }
  return count;
}

export type InlineHandlers = {
  onWiki?: (target: string, embed: boolean) => void;
  onTag?: (tag: string) => void;
  isWikiResolved?: (target: string) => boolean;
};

function wikiTarget(raw: string): { target: string; alias?: string } {
  const [left, ...rest] = raw.split("|");
  const target = left.split("#")[0].trim();
  return { target, alias: rest.length ? rest.join("|").trim() : undefined };
}

function safeMarkdownHref(raw: string): string | null {
  const url = raw.trim();
  if (!url) return null;
  if (/^(https?:|mailto:|tel:|#|\/)/i.test(url)) return url;
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return null;
  return url;
}

function markdownImageSrc(raw: string): string {
  const url = raw.trim();
  if (/^(https?:|data:image\/)/i.test(url)) return url;
  return `/api/asset/${encodePath(url)}`;
}

export function renderInline(text: string, handlers: InlineHandlers, keyPrefix = "i"): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern =
    /(!?\[\[[^\]]+\]\])|(!\[[^\]]*\]\([^)\s]+\))|(\[[^\]]+\]\([^)\s]+\))|(`[^`]+`)|(\*\*[^*]+\*\*)|(~~[^~]+~~)|(==[^=]+==)|(\*[^*]+\*)|((?<!\$)\$(?!\$)[^$\n]+?(?<!\$)\$(?!\$))|(#[^\s#]+)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let index = 0;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) out.push(text.slice(last, match.index));
    const token = match[0];
    const key = `${keyPrefix}-${index++}`;
    if (token.startsWith("![[") || token.startsWith("[[")) {
      const embed = token.startsWith("!");
      const inner = token.replace(/^!?\[\[/, "").replace(/\]\]$/, "");
      const { target, alias } = wikiTarget(inner);
      const label = alias || target;
      if (embed) {
        const lower = target.toLowerCase();
        if (/\.(png|jpe?g|gif|webp|svg|bmp|ico)$/i.test(lower)) {
          out.push(
            <Lens
              key={key}
              className="body-lens"
              imgClassName="wiki-image"
              src={`/api/asset/${encodePath(target)}`}
              alt={label}
            />,
          );
        } else {
          out.push(
            <button key={key} type="button" className="wikilink embed" onClick={() => handlers.onWiki?.(target, true)}>
              {label}
            </button>,
          );
        }
      } else {
        const unresolved = handlers.isWikiResolved ? !handlers.isWikiResolved(target) : false;
        out.push(
          <button
            key={key}
            type="button"
            className={unresolved ? "wikilink unresolved" : "wikilink"}
            title={unresolved ? target : undefined}
            onClick={() => handlers.onWiki?.(target, false)}
          >
            {label}
          </button>,
        );
      }
    } else if (token.startsWith("![")) {
      const image = token.match(/^!\[([^\]]*)\]\(([^)\s]+)\)$/);
      if (image) {
        out.push(
          <Lens
            key={key}
            className="body-lens"
            imgClassName="md-image"
            src={markdownImageSrc(image[2])}
            alt={image[1]}
          />,
        );
      } else {
        out.push(token);
      }
    } else if (token.startsWith("[")) {
      const link = token.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/);
      if (link) {
        const label = link[1];
        const rawHref = link[2];
        const href = safeMarkdownHref(rawHref);
        if (!href) {
          out.push(label);
        } else if (/\.md(?:#.*)?$/i.test(href) && !/^[a-z][a-z0-9+.-]*:/i.test(href)) {
          const target = href.replace(/\.md(?:#.*)?$/i, "");
          out.push(
            <a
              key={key}
              className="md-link"
              href={href}
              onClick={(event) => {
                event.preventDefault();
                handlers.onWiki?.(target, false);
              }}
            >
              {label}
            </a>,
          );
        } else {
          const external = /^https?:/i.test(href);
          out.push(
            <a
              key={key}
              className="md-link"
              href={href}
              target={external ? "_blank" : undefined}
              rel={external ? "noopener noreferrer" : undefined}
            >
              {label}
            </a>,
          );
        }
      } else {
        out.push(token);
      }
    } else if (token.startsWith("`")) {
      out.push(
        <code key={key} className="inline-code">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("**")) {
      out.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("~~")) {
      out.push(<del key={key}>{token.slice(2, -2)}</del>);
    } else if (token.startsWith("==")) {
      out.push(<mark key={key} className="inline-mark">{token.slice(2, -2)}</mark>);
    } else if (token.startsWith("*")) {
      out.push(<em key={key}>{token.slice(1, -1)}</em>);
    } else if (token.startsWith("$")) {
      const source = token.slice(1, -1);
      const rendered = formatMath(source);
      out.push(
        <span key={key} className="inline-math" role="math" aria-label={source}>
          {rendered || source}
        </span>,
      );
    } else if (token.startsWith("#")) {
      const tag = token.slice(1);
      out.push(
        <button key={key} type="button" className="inline-tag" onClick={() => handlers.onTag?.(tag)}>
          #{tag}
        </button>,
      );
    }
    last = match.index + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
