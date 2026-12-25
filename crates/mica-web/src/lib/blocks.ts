import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";

export type BlockKind =
  | "paragraph"
  | "heading"
  | "list"
  | "todo"
  | "quote"
  | "divider"
  | "table"
  | "code"
  | "mermaid"
  | "math"
  | "callout";

export type EditorBlock = {
  source: string;
  kind: BlockKind;
  startLine: number;
  endLine: number;
};

type MdNode = {
  type: string;
  position?: { start: { line: number }; end: { line: number } };
  depth?: number;
  lang?: string | null;
  children?: MdNode[];
};

const parser = unified().use(remarkParse).use(remarkGfm);

/** Nesting level from leading indent: two spaces per level (design serialization), capped at 5. */
export function indentLevel(line: string): number {
  const indent = line.match(/^[ \t]*/)?.[0] ?? "";
  const width = indent.replace(/\t/g, "    ").length;
  return Math.min(5, Math.floor(width / 2));
}

export function isStructuralKind(kind: BlockKind): boolean {
  return kind === "table" || kind === "code" || kind === "mermaid" || kind === "math" || kind === "callout";
}

export function structuralLabel(kind: BlockKind, lang: "zh" | "en"): string {
  switch (kind) {
    case "table":
      return lang === "zh" ? "表格" : "Table";
    case "code":
      return lang === "zh" ? "代码块" : "Code";
    case "mermaid":
      return "Mermaid";
    case "math":
      return lang === "zh" ? "数学公式" : "Math";
    case "callout":
      return "Callout";
    default:
      return lang === "zh" ? "原文" : "Source";
  }
}

function classifyNode(node: MdNode, source: string): BlockKind {
  const first = source.split("\n")[0] ?? "";
  const trimmed = first.trimStart();
  if (node.type === "code") {
    return (node.lang ?? "").toLowerCase() === "mermaid" ? "mermaid" : "code";
  }
  if (node.type === "table") return "table";
  if (node.type === "blockquote") {
    return /^>\s*\[![A-Za-z0-9_-]+\]/.test(trimmed) ? "callout" : "quote";
  }
  if (node.type === "thematicBreak") return "divider";
  if (node.type === "heading") return "heading";
  if (node.type === "list") {
    const lines = source.split("\n");
    return lines.some((line) => /^\s*[-*+]\s+\[[ xX]\]\s+/.test(line)) ? "todo" : "list";
  }
  if (trimmed.startsWith("$$") && source.trimEnd().endsWith("$$")) return "math";
  if (/^#{1,6}\s*$/.test(trimmed)) return "heading";
  if (/^>/.test(trimmed)) return "quote";
  if (/^\s*[-*+]\s+\[[ xX]\]\s*$/.test(trimmed)) return "todo";
  if (/^\s*(?:[-*+]|\d+\.)\s*$/.test(trimmed)) return "list";
  if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
    return trimmed.replace(/^[`~]+/, "").trim().toLowerCase() === "mermaid" ? "mermaid" : "code";
  }
  if (
    linesHaveTableShape(source)
  ) {
    return "table";
  }
  return "paragraph";
}

function linesHaveTableShape(source: string): boolean {
  const lines = source.split("\n").map((line) => line.trim());
  return lines.length >= 2 && lines[0].includes("|") && /^\|?\s*:?-{3,}/.test(lines[1] ?? "");
}

export function parseBlocks(body: string): EditorBlock[] {
  const normalized = body.replace(/\r\n/g, "\n");
  if (!normalized.trim()) return [];
  let root: { children?: MdNode[] };
  try {
    root = parser.parse(normalized) as unknown as { children?: MdNode[] };
  } catch {
    return [{ source: normalized.trim(), kind: "paragraph", startLine: 1, endLine: normalized.split("\n").length }];
  }
  const lines = normalized.split("\n");
  const blocks: EditorBlock[] = [];
  for (const node of root.children ?? []) {
    const position = node.position;
    if (!position) continue;
    const startLine = position.start.line;
    const endLine = Math.min(position.end.line, lines.length);
    const source = lines.slice(startLine - 1, endLine).join("\n");
    if (!source.trim()) continue;
    const kind = classifyNode(node, source);
    blocks.push({ source, kind, startLine, endLine });
  }
  if (blocks.length === 0 && normalized.trim()) {
    blocks.push({
      source: normalized.trim(),
      kind: "paragraph",
      startLine: 1,
      endLine: lines.length,
    });
  }
  return blocks;
}

export function blockSources(body: string): string[] {
  return parseBlocks(body).map((block) => block.source);
}

/** Replace one parsed block's source lines while preserving all surrounding lines. */
export function replaceBlockRange(body: string, block: EditorBlock, replacement: string): string {
  const normalized = body.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const replacementLines = replacement.replace(/\r\n/g, "\n").split("\n");
  const start = Math.max(0, block.startLine - 1);
  const deleteCount = Math.max(1, block.endLine - block.startLine + 1);
  lines.splice(start, deleteCount, ...replacementLines);
  return lines.join("\n");
}

/** Insert a new block after `index` by joining with a blank line. */
export function insertBlockSource(body: string, blocks: EditorBlock[], index: number, source: string): string {
  if (blocks.length === 0) return source;
  if (index < 0 || index >= blocks.length) {
    const trimmed = body.replace(/\s+$/, "");
    return trimmed ? `${trimmed}\n\n${source}` : source;
  }
  const block = blocks[index];
  return replaceBlockRange(body, block, `${block.source}\n\n${source}`);
}

/** Remove exactly one block's source lines without touching surrounding whitespace. */
export function removeBlockLines(body: string, block: EditorBlock): string {
  const normalized = body.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const start = Math.max(0, block.startLine - 1);
  const end = Math.min(lines.length, block.endLine);
  lines.splice(start, Math.max(0, end - start));
  return lines.join("\n");
}

/** Insert block sources at a block index while preserving all untouched lines verbatim. */
export function insertBlocksPreserving(
  body: string,
  blocks: EditorBlock[],
  insertIndex: number,
  sources: string[],
): string {
  const normalized = body.replace(/\r\n/g, "\n");
  const cleaned = sources
    .map((source) => source.replace(/\r\n/g, "\n"))
    .filter((source) => source.trim().length > 0);
  if (cleaned.length === 0) return body;
  if (blocks.length === 0) {
    const existing = normalized.trim().length === 0 ? "" : normalized.replace(/\s+$/, "\n\n");
    const suffix = normalized.endsWith("\n") || existing === "" ? "\n" : "";
    return `${existing}${cleaned.join("\n\n")}${suffix}`;
  }
  const lines = normalized.split("\n");
  let atLine: number;
  if (insertIndex <= 0) {
    atLine = Math.max(0, blocks[0].startLine - 1);
  } else if (insertIndex >= blocks.length) {
    atLine = Math.min(lines.length, blocks[blocks.length - 1].endLine);
  } else {
    atLine = Math.max(0, blocks[insertIndex].startLine - 1);
  }
  const sourceLines = cleaned.flatMap((source, index) => {
    const blockLines = source.split("\n");
    return index === 0 ? blockLines : ["", ...blockLines];
  });
  const insertion: string[] = [];
  const previous = atLine > 0 ? lines[atLine - 1] : undefined;
  const next = atLine < lines.length ? lines[atLine] : undefined;
  if (previous !== undefined && previous.trim() !== "") insertion.push("");
  insertion.push(...sourceLines);
  if (next !== undefined && next.trim() !== "") insertion.push("");
  lines.splice(atLine, 0, ...insertion);
  return lines.join("\n");
}

/** Move one block to a final block index while preserving untouched lines. */
export function moveBlockPreserving(
  body: string,
  blocks: EditorBlock[],
  fromIndex: number,
  toIndex: number,
): string {
  if (
    fromIndex < 0 ||
    fromIndex >= blocks.length ||
    toIndex < 0 ||
    toIndex >= blocks.length ||
    fromIndex === toIndex
  ) {
    return body;
  }
  const source = blocks[fromIndex].source;
  const without = removeBlockLines(body, blocks[fromIndex]);
  return insertBlocksPreserving(without, parseBlocks(without), toIndex, [source]);
}

/** Remove one block from the document while keeping surrounding blocks intact. */
export function removeBlockSource(body: string, block: EditorBlock): string {
  const normalized = body.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const start = Math.max(0, block.startLine - 1);
  const end = Math.min(lines.length, block.endLine);
  const before = lines.slice(0, start);
  const after = lines.slice(end);
  while (before.length > 0 && before[before.length - 1].trim() === "") before.pop();
  while (after.length > 0 && after[0].trim() === "") after.shift();
  if (before.length === 0) return after.join("\n");
  if (after.length === 0) return `${before.join("\n")}\n`;
  return `${before.join("\n")}\n\n${after.join("\n")}`;
}

/** Parse pasted plain text into Markdown block sources. */
export function parsePastedText(text: string): string[] {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];
  const parsed = parseBlocks(normalized);
  const out: string[] = [];
  for (const block of parsed) {
    if (block.kind === "paragraph" && block.source.includes("\n")) {
      for (const line of block.source.split("\n")) {
        const trimmed = line.trim();
        if (trimmed) out.push(trimmed);
      }
    } else {
      out.push(block.source);
    }
  }
  return out;
}

export function listKindFromSource(source: string): "list" | "todo" {
  return source.split("\n").some((line) => /^\s*[-*+]\s+\[[ xX]\]\s+/.test(line)) ? "todo" : "list";
}
