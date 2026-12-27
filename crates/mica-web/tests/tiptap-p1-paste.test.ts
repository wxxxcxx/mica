// P1 paste / completion / menu regressions (2026-12-27 review):
// Chinese-context completion, paste misclassification, context-menu
// paste, atom selections, slash-menu nesting, template insertion,
// source-mode undo, and source completion in code/math.
import { describe, expect, test } from "bun:test";
import { getSchema, type Editor, type JSONContent } from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { buildExtensions, type TiptapEditorProps } from "../src/components/tiptap/build";
import type { CtxRef } from "../src/components/tiptap/extensions";
import { completionAllowed, completionMatcher } from "../src/components/tiptap/extensions";
import {
  completionTrailingSpace,
  findTags,
  matchCompletion,
  sourceCompletionAt,
} from "../src/components/tiptap/completion";
import {
  classifyPasteText,
  flattenToInline,
  htmlHasFormatting,
  insertPaste,
  parseTsv,
  tsvToTableContent,
} from "../src/components/tiptap/paste";
import { selectionContainsAtom, slashContextAt } from "../src/components/tiptap/menus";
import { scanGuard } from "../src/components/tiptap/guard";
import { splitFrontmatter } from "../src/lib/markdown";
import { slashAllowedInContext } from "../src/lib/slash";
import {
  applySourceRedo,
  applySourceUndo,
  pushSourceUndo,
  type SourceUndoStacks,
} from "../src/lib/sourceUndo";

const ctxRef = {
  current: {
    lang: "zh",
    notePath: "当前.md",
    templates: [],
    loadTemplateContent: async () => null,
    allNotes: [],
    attachments: [],
    onWiki: () => undefined,
    onOpenTag: () => undefined,
    isWikiResolved: () => true,
    wikiComplete: true,
    uploadFiles: async () => [],
    onToast: () => undefined,
    loadNotePreview: async () => null,
  },
} as unknown as CtxRef;

const props = {
  lang: "zh",
  prefs: { spellcheck: false, wikiComplete: true },
  notePath: "当前.md",
  value: "",
  allNotes: [],
  attachments: [],
  onChange: () => undefined,
  onWiki: () => undefined,
  onOpenTag: () => undefined,
  isWikiResolved: () => true,
  uploadFiles: async () => [],
  onToast: () => undefined,
} as unknown as TiptapEditorProps;

const extensions = buildExtensions(props, ctxRef);
const schema = getSchema(extensions);
const manager = new MarkdownManager({
  extensions,
  indentation: { style: "space", size: 2 },
});

function fakeEditor(docJson: JSONContent, from: number, to = from) {
  const doc = schema.nodeFromJSON(docJson);
  const state = EditorState.create({
    schema,
    doc,
    selection: TextSelection.create(doc, from, to),
  });
  const inserted: { content: unknown; options?: unknown }[] = [];
  const dispatched: unknown[] = [];
  const chain: Record<string, unknown> = {};
  chain.focus = () => chain;
  chain.insertContent = (content: unknown, options?: unknown) => {
    inserted.push({ content, options });
    return chain;
  };
  chain.run = () => true;
  const editor = {
    state,
    schema,
    markdown: manager,
    isDestroyed: false,
    chain: () => chain,
    view: {
      dispatch: (tr: unknown) => dispatched.push(tr),
      focus: () => undefined,
    },
  } as unknown as Editor;
  return { editor, inserted, dispatched, state };
}

const paragraph = (text: string): JSONContent => ({
  type: "paragraph",
  content: text ? [{ type: "text", text }] : [],
});

// ------------------------------------------------------------- completion
describe("Chinese-context completion triggers", () => {
  test("wiki trigger glued to Chinese fires", () => {
    expect(matchCompletion("见[[笔记", "[[")).toEqual({
      start: 1,
      query: "笔记",
      text: "[[笔记",
    });
    expect(matchCompletion("see [[Note", "[[")?.query).toBe("Note");
    expect(matchCompletion("（[[笔记", "[[")?.start).toBe(1);
  });

  test("embed trigger does not double-fire as wiki", () => {
    expect(matchCompletion("图![[附件", "[[")).toBeNull();
    expect(matchCompletion("图![[附件", "![[")?.query).toBe("附件");
  });

  test("closed links and alias typing end completion", () => {
    expect(matchCompletion("[[笔记]] 后文", "[[")).toBeNull();
    expect(matchCompletion("[[笔记|别名", "[[")).toBeNull();
  });

  test("tag trigger glued to Chinese fires, ASCII words do not", () => {
    expect(matchCompletion("中文#标签", "#")?.query).toBe("标签");
    expect(matchCompletion("。#标签", "#")?.query).toBe("标签");
    expect(matchCompletion("C#", "#")).toBeNull();
    expect(matchCompletion("example.com#frag", "#")).toBeNull();
    expect(matchCompletion("# 标题", "#")).toBeNull();
  });

  test("suggestion matcher reports the range in document positions", () => {
    const matcher = completionMatcher("[[");
    const text = "见[[笔记";
    const match = matcher({
      $position: { pos: 10, nodeBefore: { isText: true, text } },
    });
    expect(match).toEqual({ range: { from: 6, to: 10 }, query: "笔记", text: "[[笔记" });
  });

  test("tag decoration ranges follow the same boundary", () => {
    const tags = findTags("中文#标签 后文 #a/b、(#x) C# http://a/#frag #123");
    expect(tags.map((tag) => tag.tag)).toEqual(["标签", "a/b", "x"]);
    expect(findTags("中文#标签")[0]).toEqual({ start: 2, end: 5, tag: "标签" });
  });

  test("trailing space follows context", () => {
    // Chinese context: no space after a wiki link.
    expect(completionTrailingSpace({ kind: "wiki", beforeText: "见", afterChar: null })).toBe(
      false,
    );
    expect(completionTrailingSpace({ kind: "wiki", beforeText: "见 ", afterChar: "后" })).toBe(
      false,
    );
    // English sentence at the end: keep flowing.
    expect(completionTrailingSpace({ kind: "wiki", beforeText: "see ", afterChar: null })).toBe(
      true,
    );
    // Existing following text/space is never split.
    expect(completionTrailingSpace({ kind: "wiki", beforeText: "see ", afterChar: "x" })).toBe(
      false,
    );
    expect(completionTrailingSpace({ kind: "wiki", beforeText: "see ", afterChar: " " })).toBe(
      false,
    );
    // Tags still need a delimiter before word characters.
    expect(completionTrailingSpace({ kind: "tag", beforeText: "中文", afterChar: null })).toBe(
      true,
    );
    expect(completionTrailingSpace({ kind: "tag", beforeText: "中文", afterChar: "。" })).toBe(
      false,
    );
  });

  test("heading allows wiki completion but not tag/slash", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "标题 [[笔记" }] },
      ],
    };
    const { editor } = fakeEditor(doc, 8);
    expect(completionAllowed(editor, 4, "wiki")).toBe(true);
    expect(completionAllowed(editor, 4, "tag")).toBe(false);
    expect(completionAllowed(editor, 4, "slash")).toBe(false);
  });

  test("code block bans every completion kind", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [{ type: "codeBlock", content: [{ type: "text", text: "[[x #y" }] }],
    };
    const { editor } = fakeEditor(doc, 3);
    expect(completionAllowed(editor, 3, "wiki")).toBe(false);
    expect(completionAllowed(editor, 3, "tag")).toBe(false);
  });
});

// ------------------------------------------------------------------ paste
describe("TSV paste", () => {
  test("quoted cells keep tabs, newlines and quotes verbatim", () => {
    const rows = parseTsv('名称\t"含\t制表"\r\n"say ""hi"""\t  保留空格  \n"多\n行"\t*x*');
    expect(rows).toEqual([
      ["名称", "含\t制表"],
      ['say "hi"', "  保留空格  "],
      ["多\n行", "*x*"],
    ]);
  });

  test("unquoted quotes stay literal and ragged text is not TSV", () => {
    expect(parseTsv('a"b\tc\nd\te')).toEqual([
      ['a"b', "c"],
      ["d", "e"],
    ]);
    expect(parseTsv("a\tb\nc")).toBeNull();
    expect(parseTsv("只有一列\n第二行")).toBeNull();
    expect(parseTsv('"未闭合\tb\nc\td')).toBeNull();
  });

  test("table cells serialise as literal text, not Markdown", () => {
    const table = tsvToTableContent([
      ["名称", "*x* [[笔记]]"],
      ["多\n行", "a|b"],
    ]);
    const markdown = manager.serialize({ type: "doc", content: [table] });
    expect(markdown).toContain("\\*x\\* \\[\\[笔记\\]\\]");
    expect(markdown).toContain("多<br>行");
    expect(markdown).toContain("a\\|b");
  });
});

describe("paste Markdown classification", () => {
  test("ordinary prose with stray symbols stays plain", () => {
    for (const prose of [
      "普通散文 * 星号 _ 下划线 ` 反引号 ~ 波浪 [TODO] 括号",
      "价格 $5 and $10，2 * 3 * 4，snake_case_name，C# 语言",
      "a * b * c 以及 ~user 路径和 [未闭合",
      "#标签 不是标题",
      "第一段有 * 一个星号。\n\n第二段有 _ 下划线和 [括号]。",
    ]) {
      expect(classifyPasteText(prose)).toBe("plain");
    }
  });

  test("single-line inline Markdown parses", () => {
    for (const inline of [
      "这是**重点**内容",
      "单行 *斜体* 文本",
      "这是*重点*内容",
      "含 `code` 与 [[笔记]] 和 [链接](https://example.com)",
      "删除 ~~旧~~ 高亮 ==新== 公式 $x^2$",
    ]) {
      expect(classifyPasteText(inline)).toBe("inline-markdown");
    }
  });

  test("block Markdown parses as blocks", () => {
    for (const block of [
      "# 标题",
      "- 列表项",
      "> 引用",
      "```js\ncode\n```",
      "| a |\n| --- |\n| 1 |",
    ]) {
      expect(classifyPasteText(block)).toBe("block-markdown");
    }
  });

  test("rich-text detection ignores plain wrappers", () => {
    expect(
      htmlHasFormatting('<meta charset="utf-8"><div style="font-family: monospace">x</div>'),
    ).toBe(false);
    expect(htmlHasFormatting("<p>plain</p>")).toBe(false);
    expect(htmlHasFormatting("<p><strong>bold</strong></p>")).toBe(true);
    expect(htmlHasFormatting('<span style="font-weight: 700">bold</span>')).toBe(true);
    expect(htmlHasFormatting('<span style="font-style: italic">italic</span>')).toBe(true);
  });

  test("flattenToInline joins blocks with hard breaks", () => {
    const flat = flattenToInline([
      { type: "heading", content: [{ type: "text", text: "标题" }] },
      {
        type: "bulletList",
        content: [
          {
            type: "listItem",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "粗", marks: [{ type: "bold" }] }],
              },
            ],
          },
        ],
      },
    ]);
    expect(flat.map((node) => node.type)).toEqual(["text", "hardBreak", "text"]);
    expect(flat[2].marks).toEqual([{ type: "bold" }]);
  });
});

describe("paste insertion contexts", () => {
  test("code block paste is literal text", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [{ type: "codeBlock", content: [{ type: "text", text: "x" }] }],
    };
    const { editor, inserted, dispatched, state } = fakeEditor(doc, 2);
    expect(insertPaste(editor, "# 不是标题\n**不是粗体**")).toBe(true);
    expect(inserted).toEqual([]);
    const tr = dispatched[0] as ReturnType<typeof state.tr.insertText>;
    expect(state.apply(tr).doc.textContent).toContain("# 不是标题\n**不是粗体**");
  });

  test("table cell paste stays inline", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                { type: "tableHeader", content: [paragraph("h")] },
                { type: "tableHeader", content: [paragraph("")] },
              ],
            },
          ],
        },
      ],
    };
    const { editor, inserted } = fakeEditor(doc, 5);
    expect(insertPaste(editor, "# 标题\n\n- **粗体**")).toBe(true);
    const content = inserted[0].content as JSONContent[];
    expect(content.every((node) => ["text", "hardBreak"].includes(node.type ?? ""))).toBe(true);
    expect(content.some((node) => node.marks?.some((mark) => mark.type === "bold"))).toBe(true);
  });

  test("TSV paste becomes a table; prose falls through; menu paste inserts plain", () => {
    const doc: JSONContent = { type: "doc", content: [paragraph("")] };
    const tsv = fakeEditor(doc, 1);
    expect(insertPaste(tsv.editor, "a\tb\n1\t2")).toBe(true);
    expect((tsv.inserted[0].content as JSONContent).type).toBe("table");

    const prose = fakeEditor(doc, 1);
    expect(insertPaste(prose.editor, "普通 * 散文")).toBe(false);
    expect(prose.inserted).toEqual([]);

    const menu = fakeEditor(doc, 1);
    expect(insertPaste(menu.editor, "<b>字面</b>", undefined, { fromMenu: true })).toBe(true);
    const blocks = menu.inserted[0].content as JSONContent[];
    expect(blocks[0].content?.[0].text).toBe("<b>字面</b>");
  });

  test("single-line inline Markdown inserts inline nodes", () => {
    const doc: JSONContent = { type: "doc", content: [paragraph("前")] };
    const { editor, inserted } = fakeEditor(doc, 2);
    expect(insertPaste(editor, "这是**重点**")).toBe(true);
    const content = inserted[0].content as JSONContent[];
    expect(content.some((node) => node.marks?.some((mark) => mark.type === "bold"))).toBe(true);
    expect(content.every((node) => node.type === "text")).toBe(true);
  });
});

// ------------------------------------------------------- atom selections
describe("atom selections", () => {
  test("selection containing a wiki link is detected", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "前 " },
            { type: "wikiLink", attrs: { target: "笔记", heading: null, alias: null } },
            { type: "text", text: " 后" },
          ],
        },
      ],
    };
    expect(selectionContainsAtom(fakeEditor(doc, 1, 6).editor)).toBe(true);
    expect(selectionContainsAtom(fakeEditor(doc, 1, 3).editor)).toBe(false);
    expect(selectionContainsAtom(fakeEditor(doc, 3, 3).editor)).toBe(false);
  });
});

// ------------------------------------------------------------------ slash
describe("slash menu contexts", () => {
  test("cell only allows inline entries", () => {
    expect(slashAllowedInContext("wikilink", "cell")).toBe(true);
    expect(slashAllowedInContext("tag", "cell")).toBe(true);
    for (const id of ["table", "code", "callout", "h1", "template", "turn", "action", "toc"]) {
      expect(slashAllowedInContext(id, "cell")).toBe(false);
    }
  });

  test("list and callout restrict block insertion", () => {
    expect(slashAllowedInContext("ul", "list")).toBe(true);
    expect(slashAllowedInContext("table", "list")).toBe(false);
    expect(slashAllowedInContext("h1", "list")).toBe(false);
    expect(slashAllowedInContext("code", "callout")).toBe(true);
    expect(slashAllowedInContext("table", "callout")).toBe(false);
    expect(slashAllowedInContext("callout", "callout")).toBe(false);
    expect(slashAllowedInContext("template", "callout")).toBe(false);
    expect(slashAllowedInContext("template", "top")).toBe(true);
    expect(slashAllowedInContext("table", "top")).toBe(true);
  });

  test("context is detected from ancestors", () => {
    const tableDoc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [{ type: "tableCell", content: [paragraph("/")] }],
            },
          ],
        },
      ],
    };
    expect(slashContextAt(fakeEditor(tableDoc, 4).editor, 4)).toBe("cell");

    const calloutDoc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "callout",
          attrs: { kind: "NOTE", title: "", inlineBody: false, emoji: "" },
          content: [paragraph("/")],
        },
      ],
    };
    expect(slashContextAt(fakeEditor(calloutDoc, 2).editor, 2)).toBe("callout");

    const listDoc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "bulletList",
          content: [{ type: "listItem", content: [paragraph("/")] }],
        },
      ],
    };
    expect(slashContextAt(fakeEditor(listDoc, 3).editor, 3)).toBe("list");
    expect(
      slashContextAt(fakeEditor({ type: "doc", content: [paragraph("/")] }, 1).editor, 1),
    ).toBe("top");
  });

  test("template frontmatter stripping covers YAML/TOML/JSON and guard blocks", () => {
    expect(splitFrontmatter("---\ntitle: T\n---\n正文").body).toBe("正文");
    expect(splitFrontmatter('+++\ntitle = "T"\n+++\n正文').body).toBe("正文");
    expect(splitFrontmatter('{"title": "T"}\n正文').body).toBe("正文");
    expect(splitFrontmatter("---\n: bad: [\n---\n正文").malformed).toBe(true);
    expect(scanGuard("正文[^1]\n\n[^1]: 脚注").map((hit) => hit.id)).toContain("footnote");
  });
});

// ------------------------------------------------------------- source mode
describe("source-mode undo stack", () => {
  test("symbol insert is undoable and redoable with caret restore", () => {
    const stacks: SourceUndoStacks = { undo: [], redo: [] };
    pushSourceUndo(stacks, { before: "中文", after: "中文[[", caretBefore: 2, caretAfter: 4 });
    expect(applySourceUndo(stacks, "中文[[")).toEqual({ value: "中文", caret: 2 });
    expect(applySourceRedo(stacks, "中文")).toEqual({ value: "中文[[", caret: 4 });
  });

  test("typing after the insert keeps Ctrl+Z native", () => {
    const stacks: SourceUndoStacks = { undo: [], redo: [] };
    pushSourceUndo(stacks, { before: "a", after: "a[[", caretBefore: 1, caretAfter: 3 });
    // Document diverged from the entry's `after`: not applicable.
    expect(applySourceUndo(stacks, "a[[笔记")).toBeNull();
    expect(stacks.undo).toHaveLength(1);
  });
});

describe("source completion contexts", () => {
  test("Chinese-glued triggers fire in source mode", () => {
    const wiki = "见[[笔记";
    expect(sourceCompletionAt(wiki, wiki.length)?.query).toBe("笔记");
    const tag = "中文#标签";
    expect(sourceCompletionAt(tag, tag.length)).toMatchObject({ query: "标签", tagMode: true });
  });

  test("code and math contexts do not fire", () => {
    const fenced = "```\n见[[笔记";
    expect(sourceCompletionAt(fenced, fenced.length)).toBeNull();
    const inlineCode = "`code [[x";
    expect(sourceCompletionAt(inlineCode, inlineCode.length)).toBeNull();
    const closedCode = "`[[x` 后";
    expect(sourceCompletionAt(closedCode, closedCode.length)).toBeNull();
    const math = "$x^2 [[y";
    expect(sourceCompletionAt(math, math.length)).toBeNull();
    const blockMath = "$$\nx [[y";
    expect(sourceCompletionAt(blockMath, blockMath.length)).toBeNull();
  });

  test("heading wiki fires, heading tag does not; prices are not math", () => {
    const headingWiki = "# 标题 [[笔记";
    expect(sourceCompletionAt(headingWiki, headingWiki.length)?.query).toBe("笔记");
    const headingTag = "# 标题 #标签";
    expect(sourceCompletionAt(headingTag, headingTag.length)).toBeNull();
    const price = "价格 $5 见[[笔记";
    expect(sourceCompletionAt(price, price.length)?.query).toBe("笔记");
  });
});
