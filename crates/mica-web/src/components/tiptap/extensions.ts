// Mica's custom Tiptap extensions, ported from experiments/tiptap-prototype
// (ADR 0019): WikiLink, WikiEmbed, Callout, MicaHardBreak, strict inline
// math, angle-bracket link/image destinations, #tag decorations, and
// [[ / ![[ / # completion via @tiptap/suggestion. Markdown tokenizer /
// parse / render hooks are the prototype's, unchanged in behaviour; the
// round-trip suite in tests/tiptap-roundtrip.test.ts pins them.
//
// Element-owned extensions live in ./elements/<name>/extension.*
// (with their element definition, editor and view); ./extensions/
// keeps only cross-element plugins (completion, read-only guard).
// This entry re-exports the public surface so existing imports keep
// working.
export {
  EXTERNAL_RELOAD_META,
  READONLY_TOGGLE_META,
  makeReadOnlyGuard,
  useReadOnlyTick,
} from "./readOnlyGuard";
export { makeWikiLink, wikiLinkClickOpens } from "./elements/wiki-link/schema";
export { parseWikiLinkSource, wikiLinkSourceText } from "./elements/wiki-link/model";
export {
  makeWikiEmbed,
  parseWikiEmbedAlias,
  wikiEmbedAliasParts,
} from "./elements/wiki-embed/schema";
export { makeCallout } from "./elements/callout/schema";
export { makeTaskItem } from "./elements/list/schema";
export {
  makeBulletList,
  makeListItem,
  makeOrderedList,
  makeTaskList,
} from "./elements/list/schema";
export { MicaHardBreak } from "./elements/hard-break/schema";
export { makeParagraph } from "./elements/paragraph/schema";
export { makeTable } from "./elements/table/schema";
export {
  INLINE_MATH_INPUT_RE,
  isInlineMathLatex,
  makeInlineMath,
} from "./elements/inline-math/schema";
export { makeBlockMath } from "./elements/block-math/schema";
export { MicaLink } from "./elements/link/schema";
export { makeMicaImage } from "./elements/image/schema";
export { makeLinkCard } from "./elements/link-card/schema";
export { makeToc } from "./elements/toc/schema";
export { makeMermaidGuard } from "./elements/mermaid/schema";
export {
  makeTagDecoration,
  scanTagDecorations,
  tagClickOpens,
  tagRangeAtSelection,
  type TagRangeAt,
} from "./elements/tag/schema";
export {
  completionAllowed,
  completionMatcher,
  makeCompletion,
  type CompletionItem,
} from "./completionExtension";
