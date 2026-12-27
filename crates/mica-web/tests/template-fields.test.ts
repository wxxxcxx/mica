import { describe, expect, test } from "bun:test";
import {
  buildTemplateContent,
  extractTemplateVars,
  hasUnclosedTemplateVar,
  isKnownTemplateVar,
  parseTemplateContent,
} from "../src/lib/templateFields";

describe("template fields", () => {
  test("parses YAML fields and keeps unmanaged lines verbatim", () => {
    const parsed = parseTemplateContent(
      "---\nicon: 📝\ntitle_format: \"{{date}} 日记\"\ntags:\n  - 日记\n  - 生活\ncustom: keep\n---\n## {{cursor}}\n",
    );
    expect(parsed.icon).toBe("📝");
    expect(parsed.titleFormat).toBe("{{date}} 日记");
    expect(parsed.tags).toEqual(["日记", "生活"]);
    expect(parsed.body).toBe("## {{cursor}}\n");
    const built = buildTemplateContent(parsed, {
      icon: "🌙",
      titleFormat: "{{date}} 夜记",
      description: "睡前",
      tags: ["日记"],
      body: parsed.body,
    });
    expect(built).toContain("custom: keep");
    expect(built).toContain('icon: "🌙"');
    expect(built).toContain('tags: ["日记"]');
    expect(built.endsWith("## {{cursor}}\n")).toBe(true);
    const reparsed = parseTemplateContent(built);
    expect(reparsed.icon).toBe("🌙");
    expect(reparsed.description).toBe("睡前");
    expect(reparsed.tags).toEqual(["日记"]);
  });

  test("clearing every field drops managed keys but keeps custom ones", () => {
    const parsed = parseTemplateContent("---\nicon: 📝\ncustom: 1\n---\nbody\n");
    const built = buildTemplateContent(parsed, {
      icon: "",
      titleFormat: "",
      description: "",
      tags: [],
      body: "body\n",
    });
    expect(built).toBe("---\ncustom: 1\n---\nbody\n");
  });

  test("no frontmatter: fields create YAML, empty fields stay plain", () => {
    const parsed = parseTemplateContent("# {{title}}\n");
    expect(parsed.format).toBeNull();
    expect(
      buildTemplateContent(parsed, { icon: "", titleFormat: "", description: "", tags: [], body: "# {{title}}\n" }),
    ).toBe("# {{title}}\n");
    const built = buildTemplateContent(parsed, {
      icon: "📝",
      titleFormat: "",
      description: "",
      tags: ["a/b"],
      body: "# {{title}}\n",
    });
    expect(parseTemplateContent(built).tags).toEqual(["a/b"]);
  });

  test("TOML and JSON keep their format", () => {
    const toml = parseTemplateContent('+++\nicon = "📝"\ntags = ["a", "b"]\ncustom = 1\n+++\nbody\n');
    expect(toml.tags).toEqual(["a", "b"]);
    const builtToml = buildTemplateContent(toml, {
      icon: "🌙",
      titleFormat: "",
      description: "",
      tags: ["c"],
      body: "body\n",
    });
    expect(builtToml.startsWith("+++\n")).toBe(true);
    expect(builtToml).toContain("custom = 1");
    expect(parseTemplateContent(builtToml).tags).toEqual(["c"]);

    const json = parseTemplateContent('{"icon":"📝","tags":["a"],"custom":1}\nbody\n');
    expect(json.icon).toBe("📝");
    const builtJson = buildTemplateContent(json, {
      icon: "",
      titleFormat: "{{date}}",
      description: "",
      tags: [],
      body: "body\n",
    });
    const reparsed = parseTemplateContent(builtJson);
    expect(reparsed.titleFormat).toBe("{{date}}");
    expect(reparsed.unmanagedJson.custom).toBe(1);
  });

  test("variables: extraction, known names, unclosed detection", () => {
    expect(extractTemplateVars("{{date}} {{bogus}} {{date:+1d}} {{date}}")).toEqual([
      "{{date}}",
      "{{bogus}}",
      "{{date:+1d}}",
    ]);
    expect(isKnownTemplateVar("{{date:YYYY-MM-DD}}")).toBe(true);
    expect(isKnownTemplateVar("{{bogus}}")).toBe(false);
    expect(hasUnclosedTemplateVar("{{date")).toBe(true);
    expect(hasUnclosedTemplateVar("{{date}} ok")).toBe(false);
  });
});
