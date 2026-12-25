// highlight.js ships types for its main entry only, not per-language
// grammar modules; lowlight register() accepts them as LanguageFn.
declare module "highlight.js/lib/languages/*" {
  import type { LanguageFn } from "highlight.js";
  const grammar: LanguageFn;
  export default grammar;
}
