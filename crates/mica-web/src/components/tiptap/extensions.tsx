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
} from "./extensions/readOnlyGuard";
export { makeWikiLink, parseWikiLinkSource, wikiLinkClickOpens, wikiLinkSourceText } from "./elements/wiki-link/extension";
export {
  makeWikiEmbed,
  parseWikiEmbedAlias,
  wikiEmbedAliasParts,
} from "./elements/wiki-embed/extension";
export { makeCallout } from "./elements/callout/extension";
export { makeTaskItem } from "./elements/list/taskItem";
export {
  makeBulletList,
  makeListItem,
  makeOrderedList,
  makeTaskList,
} from "./elements/list/extension";
export { MicaHardBreak } from "./elements/hard-break/extension";
export { makeParagraph } from "./elements/paragraph/extension";
export { makeTable } from "./elements/table/extension";
export {
  INLINE_MATH_INPUT_RE,
  isInlineMathLatex,
  makeInlineMath,
} from "./elements/inline-math/extension";
export { makeBlockMath } from "./elements/block-math/extension";
export { MicaLink } from "./elements/link/extension";
export { makeMicaImage } from "./elements/image/extension";
export { makeLinkCard } from "./elements/link-card/extension";
export { makeToc } from "./elements/toc/extension";
export { makeMermaidGuard } from "./elements/mermaid/extension";
export {
  makeTagDecoration,
  scanTagDecorations,
  tagClickOpens,
  tagRangeAtSelection,
  type TagRangeAt,
} from "./elements/tag/extension";
export {
  completionAllowed,
  completionMatcher,
  makeCompletion,
  type CompletionItem,
} from "./extensions/completion";
