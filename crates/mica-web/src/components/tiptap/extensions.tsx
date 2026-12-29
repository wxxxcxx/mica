// Mica's custom Tiptap extensions, ported from experiments/tiptap-prototype
// (ADR 0019): WikiLink, WikiEmbed, Callout, MicaHardBreak, strict inline
// math, angle-bracket link/image destinations, #tag decorations, and
// [[ / ![[ / # completion via @tiptap/suggestion. Markdown tokenizer /
// parse / render hooks are the prototype's, unchanged in behaviour; the
// round-trip suite in tests/tiptap-roundtrip.test.ts pins them.
//
// Implementation lives in ./extensions/ split by block; this entry
// re-exports the public surface so existing imports keep working.
export {
  EXTERNAL_RELOAD_META,
  READONLY_TOGGLE_META,
  makeReadOnlyGuard,
  useReadOnlyTick,
} from "./extensions/readOnlyGuard";
export { makeWikiLink, parseWikiLinkSource, wikiLinkClickOpens, wikiLinkSourceText } from "./extensions/wikiLink";
export {
  makeWikiEmbed,
  parseWikiEmbedAlias,
  wikiEmbedAliasParts,
} from "./extensions/wikiEmbed";
export { makeCallout } from "./extensions/callout";
export { makeTaskItem } from "./extensions/taskItem";
export {
  makeBulletList,
  makeListItem,
  makeOrderedList,
  makeTaskList,
} from "./extensions/lists";
export { MicaHardBreak, makeParagraph, makeTable } from "./extensions/core";
export {
  INLINE_MATH_INPUT_RE,
  isInlineMathLatex,
  makeBlockMath,
  makeInlineMath,
} from "./extensions/math";
export { MicaLink, makeMicaImage } from "./extensions/linkImage";
export { makeLinkCard } from "./extensions/linkCard";
export { makeToc } from "./extensions/toc";
export {
  makeTagDecoration,
  scanTagDecorations,
  tagClickOpens,
  tagRangeAtSelection,
  type TagRangeAt,
} from "./extensions/tagDecoration";
export {
  completionAllowed,
  completionMatcher,
  makeCompletion,
  type CompletionItem,
} from "./extensions/completion";
