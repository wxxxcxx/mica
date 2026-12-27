// Frontmatter splitting, mirroring crates/mica-core/src/parse/frontmatter.rs
// exactly for delimiters: optional BOM, first line trimmed must be `---`
// (YAML, closed by a `---` or `...` line), `+++` (TOML, closed by `+++`),
// or start with `{` (JSON object, brace-counted). The core save path
// (edit::replace_body) keeps `content[..body_offset]` verbatim and appends
// the body the client sends, so the client's body must start exactly at
// the core's body_offset: stripping less duplicates the frontmatter on
// save, stripping more deletes it.
//
// Payload validity is the one part the client cannot decide exactly
// without YAML/TOML parsers: the core degrades to "no frontmatter, whole
// content is body" when the payload does not parse to a mapping. Callers
// that have the note detail should pass the backend-reported
// `frontmatter_format` as the hint, which makes the decision exact.
// Without a hint a conservative structural check is used (previews only);
// anything it rejects is reported as `malformed` so the editor guard can
// force source mode instead of letting Tiptap mangle the block.

export type FrontmatterFormat = "yaml" | "toml" | "json";

export type FrontmatterSplit = {
  /** Verbatim prefix up to the core's body_offset (BOM + block + newline). */
  prefix: string;
  body: string;
  format: FrontmatterFormat | null;
  /**
   * A frontmatter-shaped block the core would not accept as frontmatter
   * (invalid payload, unclosed delimiter, or a hint/shape mismatch).
   * The whole content is the body; the guard forces source mode.
   */
  malformed: boolean;
};

const BOM = "\uFEFF";

function normalizeHint(hint: string | null | undefined): FrontmatterFormat | "none" | null {
  if (!hint) return null;
  const lower = hint.toLowerCase();
  if (lower === "yaml" || lower === "toml" || lower === "json") return lower;
  if (lower === "none") return "none";
  return null;
}

/** Lines with their start offsets; line text excludes the `\n` and a `\r`. */
function linesOf(content: string, from: number): { text: string; start: number; next: number }[] {
  const lines: { text: string; start: number; next: number }[] = [];
  let pos = from;
  while (pos < content.length) {
    const nl = content.indexOf("\n", pos);
    const end = nl === -1 ? content.length : nl;
    const raw = content.slice(pos, end);
    lines.push({
      text: raw.endsWith("\r") ? raw.slice(0, -1) : raw,
      start: pos,
      next: nl === -1 ? content.length : nl + 1,
    });
    if (nl === -1) break;
    pos = nl + 1;
  }
  return lines;
}

export function splitFrontmatter(
  content: string,
  hint?: string | null,
): FrontmatterSplit {
  const formatHint = normalizeHint(hint);
  const bomLen = content.startsWith(BOM) ? BOM.length : 0;
  const lines = linesOf(content, bomLen);
  const firstLine = lines[0]?.text.trim() ?? "";
  const whole = (malformed: boolean): FrontmatterSplit => ({
    prefix: "",
    body: content,
    format: null,
    malformed,
  });

  if (firstLine === "---" || firstLine === "+++") {
    const format: FrontmatterFormat = firstLine === "---" ? "yaml" : "toml";
    const closers = format === "yaml" ? ["---", "..."] : ["+++"];
    const payloadStart = lines[0].next;
    for (let i = 1; i < lines.length; i += 1) {
      if (!closers.includes(lines[i].text.trim())) continue;
      const payload = content.slice(payloadStart, lines[i].start);
      const accepted =
        formatHint !== null
          ? formatHint === format
          : format === "yaml"
            ? isYamlMapping(payload)
            : isTomlMapping(payload);
      if (!accepted) {
        // `---\n\ntext\n\n---` is thematic-break usage, not a failed
        // frontmatter attempt: the core keeps it as body and Tiptap
        // round-trips hr/paragraph/hr losslessly, so don't guard it.
        const blankBounded = /^\r?\n/.test(payload) && /\n[ \t]*\r?\n$/.test(payload);
        return whole(!blankBounded);
      }
      const bodyOffset = lines[i].next;
      return {
        prefix: content.slice(0, bodyOffset),
        body: content.slice(bodyOffset),
        format,
        malformed: false,
      };
    }
    // Unclosed delimiter: the core keeps the whole content as body. Only
    // flag it when the following lines actually look like frontmatter
    // payload; a lone `---` thematic break at the top is ordinary body.
    const looksLikePayload = lines
      .slice(1, 4)
      .some((line) =>
        format === "yaml"
          ? /^[^\s#][^:\n]*:(?:\s|$)/.test(line.text)
          : /^[^\s#][^=\n]*=/.test(line.text),
      );
    return whole(looksLikePayload || formatHint === format);
  }

  if (firstLine.startsWith("{")) {
    // JSON: brace counting from the first `{`, strings honoured, exactly
    // like the core. No blank line is required after the object.
    const open = bomLen + (lines[0].text.length - lines[0].text.trimStart().length);
    let depth = 0;
    let inString = false;
    let escaped = false;
    let close = -1;
    for (let i = open; i < content.length; i += 1) {
      const ch = content[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        if (depth === 0) {
          close = i;
          break;
        }
      }
    }
    if (close === -1) return whole(true);
    const payload = content.slice(open, close + 1);
    let parses = true;
    try {
      JSON.parse(payload);
    } catch {
      parses = false;
    }
    const accepted = formatHint !== null ? formatHint === "json" : parses;
    if (!accepted) return whole(true);
    let bodyOffset = close + 1;
    if (content[bodyOffset] === "\r") bodyOffset += 1;
    if (content[bodyOffset] === "\n") bodyOffset += 1;
    return {
      prefix: content.slice(0, bodyOffset),
      body: content.slice(bodyOffset),
      format: "json",
      malformed: false,
    };
  }

  // No frontmatter shape. A hint claiming frontmatter means the index and
  // the file disagree; flag it so the guard forces source mode.
  return whole(formatHint !== null && formatHint !== "none");
}

export function joinFrontmatter(prefix: string, body: string): string {
  return prefix + body;
}

export function stripFrontmatter(content: string, hint?: string | null): string {
  return splitFrontmatter(content, hint).body;
}

// ------------------------------------------------------- payload heuristics
// Only used without a backend hint. They answer "would the core's parser
// accept this payload as a mapping?" for the shapes real frontmatter
// takes, and reject the known-invalid ones (sequence/scalar roots,
// unclosed flow collections, tab indentation, missing values). Exotic
// payloads may be misjudged; the save-critical path passes the hint.

function significantLines(payload: string): { text: string; indent: number }[] {
  return payload
    .split("\n")
    .map((raw) => raw.replace(/\r$/, ""))
    .filter((line) => line.trim() !== "" && !line.trimStart().startsWith("#"))
    .map((line) => ({ text: line, indent: line.length - line.trimStart().length }));
}

/** True when brackets opened in `text` all close (quotes honoured). */
function flowBalanced(text: string): boolean {
  const stack: string[] = [];
  let quote: string | null = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote === '"') {
      if (ch === "\\") i += 1;
      else if (ch === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (ch === "'" && text[i + 1] === "'") i += 1;
      else if (ch === "'") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "[" || ch === "{") stack.push(ch);
    else if (ch === "]" || ch === "}") {
      const open = stack.pop();
      if ((ch === "]" && open !== "[") || (ch === "}" && open !== "{")) return false;
    }
  }
  return stack.length === 0 && quote === null;
}

/** Net bracket depth change of a line, quotes honoured. */
function flowDelta(text: string): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote === '"') {
      if (ch === "\\") i += 1;
      else if (ch === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (ch === "'" && text[i + 1] === "'") i += 1;
      else if (ch === "'") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "[" || ch === "{") depth += 1;
    else if (ch === "]" || ch === "}") depth -= 1;
  }
  return depth;
}

const YAML_KEY =
  /^(?:("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^:\s#][^:#]*?)\s*:(?:\s|$)|<<\s*:(?:\s|$)|\?\s)/;

function isYamlMapping(payload: string): boolean {
  if (payload.trim() === "") return true; // core: empty payload is {}
  if (/^\t/m.test(payload) || /^ +\t/m.test(payload)) return false;
  const lines = significantLines(payload);
  if (lines.length === 0) return false; // comment-only parses to null
  const first = lines[0].text.trimStart();
  if (first === "-" || first.startsWith("- ")) return false; // sequence root
  if (first.startsWith("[")) return false;
  if (first.startsWith("{")) {
    return flowBalanced(payload) && payload.includes(":");
  }
  let flowDepth = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const { text, indent } = lines[i];
    if (flowDepth > 0) {
      // Continuation of a flow collection value; it must eventually close.
      flowDepth += flowDelta(text);
      if (flowDepth < 0) return false;
      continue;
    }
    if (indent > 0) continue; // nested value / block scalar content
    const match = YAML_KEY.exec(text);
    if (!match) return false; // top-level scalar or junk line
    const value = text.slice(match[0].length).trimStart();
    if (value.startsWith("[") || value.startsWith("{")) {
      flowDepth = flowDelta(value);
      if (flowDepth < 0) return false;
    }
  }
  return flowDepth === 0;
}

const TOML_KEY = /^(?:[A-Za-z0-9_-]+|"(?:[^"\\]|\\.)*"|'[^']*')(?:\s*\.\s*(?:[A-Za-z0-9_-]+|"(?:[^"\\]|\\.)*"|'[^']*'))*\s*=/;

function isTomlMapping(payload: string): boolean {
  if (payload.trim() === "") return true;
  const lines = significantLines(payload);
  const seenKeys = new Set<string>();
  let inTable = false;
  for (let i = 0; i < lines.length; i += 1) {
    const text = lines[i].text.trim();
    if (/^\[\[?[^\]]+\]\]?$/.test(text)) {
      inTable = true;
      continue;
    }
    // Continuation of a multi-line array/string value.
    if (i > 0 && !flowBalanced(lines.slice(0, i).map((l) => l.text).join("\n"))) continue;
    const match = TOML_KEY.exec(text);
    if (!match) return false;
    const value = text.slice(match[0].length).trim();
    if (value === "") return false; // `title =` is invalid TOML
    if (!inTable) {
      const key = match[0].replace(/\s*=$/, "").trim();
      if (seenKeys.has(key)) return false; // duplicate key: parser error
      seenKeys.add(key);
    }
    if (
      (value.startsWith("[") || value.startsWith("{")) &&
      !flowBalanced(lines.slice(i).map((l) => l.text).join("\n"))
    ) {
      return false;
    }
    if (
      (value.startsWith('"') && !/^"(?:[^"\\]|\\.)*"\s*(?:#.*)?$/.test(value) && !value.startsWith('"""')) ||
      (value.startsWith("'") && !/^'[^']*'\s*(?:#.*)?$/.test(value) && !value.startsWith("'''"))
    ) {
      return false;
    }
  }
  return flowBalanced(payload);
}
