import { Link as LinkIcon } from "lucide-react";
import type { ElementDefinition } from "../../types";

export const linkElement: ElementDefinition = {
  type: "link",
  label: { zh: "链接", en: "Link" },
  icon: LinkIcon,
  click: { policy: "edit-first" },
  actions: (ctx) => [
    {
      id: "link.open",
      label: { zh: "打开链接", en: "Open link" },
      icon: LinkIcon,
      group: "primary",
      order: { toolbar: 10, mobile: 10, context: 10 },
      run: () => {
        const href = String(
          ctx.editor.getAttributes("link").href ?? "",
        );
        if (href) window.open(href, "_blank", "noopener,noreferrer");
      },
    },
    {
      id: "link.edit",
      label: { zh: "编辑链接", en: "Edit link" },
      icon: LinkIcon,
      group: "primary",
      order: { toolbar: 20, mobile: 20, context: 20 },
      run: () => ctx.host.commands.openLinkEditor(),
    },
  ],
};
