// Template field editing: the editor edits icon / title_format / tags /
// description as fields plus the body, never the raw frontmatter.
// Parsing keeps every unmanaged frontmatter line verbatim (custom
// fields survive a save); only the managed keys are rewritten, in the
// file's own frontmatter format (YAML / TOML / JSON).
import { splitFrontmatter, type FrontmatterFormat } from "./markdown";

export type TemplateFields = {
  icon: string;
  titleFormat: string;
  description: string;
  tags: string[];
  body: string;
};

export type ParsedTemplate = TemplateFields & {
  format: FrontmatterFormat | null;
  /** Frontmatter-shaped but unparseable: body is the whole file and
   *  field editing must not prepend a second frontmatter block. */
  malformed: boolean;
  /** Verbatim unmanaged frontmatter lines (YAML/TOML), in order. */
  unmanagedLines: string[];
  /** Unmanaged keys for JSON frontmatter. */
  unmanagedJson: Record<string, unknown>;
};

const MANAGED_KEYS = ["icon", "title_format", "description", "tags"];

function unquote(raw: string): string {
  const value = raw.trim();
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    try {
      return JSON.parse(value) as string;
    } catch {
      return value.slice(1, -1);
    }
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replace(/''/g, "'");
  }
  return value;
}

function parseTagValue(raw: string): string[] {
  const value = raw.trim();
  if (value.startsWith("[")) {
    try {
      const parsed = JSON.parse(value.replace(/'/g, '"')) as unknown;
      if (Array.isArray(parsed)) return parsed.map((item) => String(item).trim()).filter(Boolean);
    } catch {
      // fall through to the loose split below
    }
    return value
      .replace(/^\[|\]$/g, "")
      .split(",")
      .map((item) => unquote(item))
      .filter(Boolean);
  }
  return value
    .split(",")
    .map((item) => unquote(item).replace(/^#/, ""))
    .filter(Boolean);
}

export function parseTemplateContent(content: string): ParsedTemplate {
  const split = splitFrontmatter(content);
  const base: ParsedTemplate = {
    icon: "",
    titleFormat: "",
    description: "",
    tags: [],
    body: split.body,
    format: split.format,
    malformed: split.malformed,
    unmanagedLines: [],
    unmanagedJson: {},
  };
  if (!split.format) return base;

  if (split.format === "json") {
    try {
      const object = JSON.parse(split.prefix.trim()) as Record<string, unknown>;
      for (const [key, value] of Object.entries(object)) {
        if (key === "icon") base.icon = String(value ?? "");
        else if (key === "title_format") base.titleFormat = String(value ?? "");
        else if (key === "description") base.description = String(value ?? "");
        else if (key === "tags") {
          base.tags = Array.isArray(value)
            ? value.map((item) => String(item).trim()).filter(Boolean)
            : parseTagValue(String(value ?? ""));
        } else base.unmanagedJson[key] = value;
      }
    } catch {
      base.malformed = true;
      base.body = content;
    }
    return base;
  }

  // YAML / TOML: walk top-level `key: value` / `key = value` lines.
  // Indented or list lines belong to the key above them.
  const payload = split.prefix
    .replace(/^\uFEFF/, "")
    .split("\n")
    .slice(1, -1);
  // Drop the closing delimiter line (and a possible trailing empty line).
  while (payload.length && ["---", "...", "+++", ""].includes(payload[payload.length - 1].trim())) {
    payload.pop();
  }
  const keyPattern =
    split.format === "yaml" ? /^([A-Za-z0-9_-]+):\s?(.*)$/ : /^([A-Za-z0-9_-]+)\s*=\s*(.*)$/;
  let currentKey: string | null = null;
  for (const line of payload) {
    const match = line.match(keyPattern);
    const isTopLevel = match && !/^\s/.test(line);
    if (isTopLevel) {
      currentKey = match[1];
      const value = match[2] ?? "";
      if (currentKey === "icon") base.icon = unquote(value);
      else if (currentKey === "title_format") base.titleFormat = unquote(value);
      else if (currentKey === "description") base.description = unquote(value);
      else if (currentKey === "tags") base.tags = parseTagValue(value);
      else base.unmanagedLines.push(line);
      continue;
    }
    if (currentKey === "tags") {
      const item = line.trim().replace(/^-\s*/, "").replace(/,$/, "");
      if (item && item !== "[" && item !== "]") {
        base.tags.push(unquote(item).replace(/^#/, ""));
      }
      continue;
    }
    if (currentKey && MANAGED_KEYS.includes(currentKey)) continue;
    base.unmanagedLines.push(line);
  }
  base.tags = [...new Set(base.tags.map((tag) => tag.replace(/^#/, "").trim()).filter(Boolean))];
  return base;
}

function quote(value: string): string {
  return JSON.stringify(value);
}

export function buildTemplateContent(parsed: ParsedTemplate, fields: TemplateFields): string {
  const body = fields.body;
  const managed: [string, string][] = [];
  if (fields.icon.trim()) managed.push(["icon", fields.icon.trim()]);
  if (fields.titleFormat.trim()) managed.push(["title_format", fields.titleFormat.trim()]);
  if (fields.description.trim()) managed.push(["description", fields.description.trim()]);

  if (parsed.format === "json") {
    const object: Record<string, unknown> = { ...parsed.unmanagedJson };
    for (const [key, value] of managed) object[key] = value;
    if (fields.tags.length) object.tags = fields.tags;
    if (Object.keys(object).length === 0) return body;
    return `${JSON.stringify(object, null, 2)}\n${body}`;
  }

  const format = parsed.format ?? "yaml";
  const lines = [...parsed.unmanagedLines];
  if (format === "toml") {
    for (const [key, value] of managed) lines.push(`${key} = ${quote(value)}`);
    if (fields.tags.length) lines.push(`tags = [${fields.tags.map(quote).join(", ")}]`);
    if (!lines.length) return body;
    return `+++\n${lines.join("\n")}\n+++\n${body}`;
  }
  for (const [key, value] of managed) lines.push(`${key}: ${quote(value)}`);
  if (fields.tags.length) lines.push(`tags: [${fields.tags.map(quote).join(", ")}]`);
  if (!lines.length) return body;
  return `---\n${lines.join("\n")}\n---\n${body}`;
}

// ---------------------------------------------------------------- variables

/** Every variable the inserter offers, grouped as in the design. */
export const TEMPLATE_VAR_GROUPS: { zh: string; en: string; vars: [string, string, string][] }[] = [
  {
    zh: "时间",
    en: "Time",
    vars: [
      ["{{date}}", "日期", "Date"],
      ["{{time}}", "时间", "Time"],
      ["{{datetime}}", "日期时间", "Date & time"],
      ["{{weekday}}", "星期", "Weekday"],
      ["{{week}}", "第几周", "Week number"],
      ["{{date:+1d}}", "明天", "Tomorrow"],
      ["{{date:-1w}}", "一周前", "A week ago"],
      ["{{date:YYYY-MM-DD}}", "自定义格式", "Custom format"],
    ],
  },
  {
    zh: "笔记",
    en: "Note",
    vars: [
      ["{{title}}", "笔记标题", "Note title"],
      ["{{filename}}", "文件名", "File name"],
      ["{{folder}}", "所在文件夹", "Folder"],
    ],
  },
  {
    zh: "插入",
    en: "Insert",
    vars: [
      ["{{cursor}}", "光标落点", "Cursor position"],
      ["{{clipboard}}", "剪贴板内容", "Clipboard"],
    ],
  },
];

export const TEMPLATE_VARS = TEMPLATE_VAR_GROUPS.flatMap((group) => group.vars.map(([code]) => code));

const KNOWN_VAR_NAMES = new Set([
  "date",
  "time",
  "datetime",
  "weekday",
  "week",
  "title",
  "filename",
  "folder",
  "cursor",
  "clipboard",
]);

export function templateVarName(code: string): string {
  return code.replace(/^\{\{|\}\}$/g, "").split(":")[0].trim().toLowerCase();
}

export function isKnownTemplateVar(code: string): boolean {
  return KNOWN_VAR_NAMES.has(templateVarName(code));
}

/** All `{{...}}` codes in order, de-duplicated. */
export function extractTemplateVars(text: string): string[] {
  const seen = new Set<string>();
  for (const match of text.matchAll(/\{\{[^}\n]*\}\}/g)) seen.add(match[0]);
  return [...seen];
}

/** True when a `{{` is never closed on its line. */
export function hasUnclosedTemplateVar(text: string): boolean {
  return /\{\{(?![^}\n]*\}\})/.test(text);
}
