// Hard-break node: official HardBreak plus `<br>` Markdown tokenizer.
import { HardBreak } from "@tiptap/extension-hard-break";

export const MicaHardBreak = HardBreak.extend({
  markdownTokenizer: {
    name: "br",
    level: "inline",
    start: (src: string) => src.search(/<br\s*\/?>/i),
    tokenize(src: string) {
      const match = /^<br\s*\/?>/i.exec(src);
      if (!match) return undefined;
      return { type: "br", raw: match[0] };
    },
  },
});
