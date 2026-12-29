import { Bookmark } from "lucide-react";
import { extraSlash, slashChain } from "../../element-framework/helpers";
import type { ElementDefinition } from "../../element-framework/definition";

export const linkCardElement: ElementDefinition = {
  type: "linkCard",
  label: { zh: "链接卡片", en: "Link card" },
  icon: Bookmark,
  click: "two-stage",
  slash: [
    extraSlash({
      id: "linkCard", group: "insert",
      label: { zh: "链接卡片", en: "Link card" },
      order: 3,
      matchWords: ["link", "链接卡片", "bookmark", "书签"],
      insert: (ctx) => {
        // Empty URL: the card opens in edit mode and serialises
        // to nothing until a real URL is entered, instead of
        // writing a placeholder example.com link into the note.
        slashChain(ctx)
          .insertContent({ type: "linkCard", attrs: { url: "", title: "", bare: true } })
          .run();
      },
    }),
  ],
};
