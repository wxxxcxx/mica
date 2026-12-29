import {
  Heading1, Heading2, Heading3, Heading4, Heading5, Heading6,
} from "lucide-react";
import { catalogueSlash, slashChain } from "../../element-framework/helpers";
import type { ElementDefinition, SlashSpec } from "../../element-framework/definition";

const headingSlash = (
  level: 1 | 2 | 3 | 4 | 5 | 6,
  descZh: string,
  descEn: string,
  kwZh: string,
  kwEn: string,
): SlashSpec =>
  catalogueSlash({
    id: `h${level}`,
    group: "basic",
    label: { zh: `标题 ${level}`, en: `Heading ${level}` },
    desc: { zh: descZh, en: descEn },
    md: "#".repeat(level),
    kwZh,
    kwEn,
    order: level,
    insert: (ctx) => { slashChain(ctx).setHeading({ level }).run(); },
  });

export const headingElement: ElementDefinition = {
  type: "heading",
  label: { zh: "标题", en: "Heading" },
  icon: Heading1,
  click: "none",
  turnInto: [
    { id: "h1", label: { zh: "标题 1", en: "Heading 1" }, icon: Heading1, order: 2 },
    { id: "h2", label: { zh: "标题 2", en: "Heading 2" }, icon: Heading2, order: 3 },
    { id: "h3", label: { zh: "标题 3", en: "Heading 3" }, icon: Heading3, order: 4 },
    { id: "h4", label: { zh: "标题 4", en: "Heading 4" }, icon: Heading4, order: 5 },
    { id: "h5", label: { zh: "标题 5", en: "Heading 5" }, icon: Heading5, order: 6 },
    { id: "h6", label: { zh: "标题 6", en: "Heading 6" }, icon: Heading6, order: 7 },
  ],
  slash: [
    headingSlash(1, "大章节标题", "Large section heading", "标题 一级 大标题", "h1 heading1 title heading"),
    headingSlash(2, "章节标题", "Section heading", "标题 二级 章节", "h2 heading2 title heading"),
    headingSlash(3, "小节标题", "Subsection heading", "标题 三级 小节", "h3 heading3 title heading"),
    headingSlash(4, "四级标题", "Fourth-level heading", "标题 四级", "h4 heading4 heading"),
    headingSlash(5, "五级标题", "Fifth-level heading", "标题 五级", "h5 heading5 heading"),
    headingSlash(6, "六级标题", "Sixth-level heading", "标题 六级", "h6 heading6 heading"),
  ],
};
