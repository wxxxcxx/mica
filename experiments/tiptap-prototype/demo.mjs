// Prints one full Mica note through parse -> JSON -> serialize so a human
// can eyeball the round-trip. Run: npm run demo
import { MarkdownManager } from "@tiptap/markdown";
import { prototypeExtensions } from "./extensions.mjs";

const manager = new MarkdownManager({
  extensions: prototypeExtensions(),
  indentation: { style: "space", size: 2 },
});

const src = [
  "# Title",
  "",
  "Intro with [[Note|alias]], ==highlight==, $x^2$ and #tag.",
  "",
  "> [!NOTE] Heads up",
  "> Callout body with [[Other]] and **bold**.",
  "",
  "- [ ] todo",
  "- [x] done",
  "",
  "![[img.png|diagram|400]]",
  "",
  "```mermaid",
  "graph TD",
  "  A-->B",
  "```",
  "",
  "$$",
  "\\frac{a}{b}",
  "$$",
].join("\n");

const json = manager.parse(src);
const out = manager.serialize(json).replace(/\n+$/, "");
console.log("--- input ---\n" + src);
console.log("\n--- tiptap json ---\n" + JSON.stringify(json, null, 2));
console.log("\n--- output ---\n" + out);
console.log("\nround-trip exact:", out === src);
