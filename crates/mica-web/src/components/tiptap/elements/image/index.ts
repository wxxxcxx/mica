import {
  Download, Image as ImageIcon, Maximize2, Paintbrush, Type,
} from "lucide-react";
import { imageInBlock } from "../../blockops";
import { IMAGE_EXT } from "../shared/model";
import { kindAction } from "../../element-framework/helpers";
import type { ElementAction, ElementContext, ElementDefinition } from "../../element-framework/definition";

/** The image a block carries, when the Image kind menu applies:
 *  an image node, or a wiki embed pointing at an image file. */
function imageTarget(ctx: ElementContext) {
  if (!ctx.block) return null;
  const image = imageInBlock(ctx.block);
  if (!image) return null;
  if (
    image.kind === "wikiEmbed" &&
    !IMAGE_EXT.test(
      String(image.node.attrs.target ?? ""),
    )
  ) {
    return null;
  }
  return image;
}

function imageActions(ctx: ElementContext): ElementAction[] {
  const { editor, host, dialogs } = ctx;
  const image = imageTarget(ctx);
  if (!image) return [];
  const src = String(
    image.kind === "image" ? image.node.attrs.src ?? "" : image.node.attrs.target ?? "",
  );
  const caption = String(
    image.kind === "image" ? image.node.attrs.alt ?? "" : image.node.attrs.caption ?? "",
  );
  return [
    kindAction({
      id: "image.caption",
      label: { zh: "图注", en: "Caption" },
      icon: Type,
      run: () => dialogs?.onImageCaption(image.pos, image.kind, caption, image.node),
    }),
    kindAction({
      id: "image.replace",
      label: { zh: "替换", en: "Replace" },
      icon: ImageIcon,
      run: () => dialogs?.onReplaceImage(image.pos, image.kind, image.node),
    }),
    kindAction({
      id: "image.download",
      label: { zh: "下载", en: "Download" },
      icon: Download,
      run: () => {
        const a = document.createElement("a");
        a.href = host.vault.resolveAssetUrl(src);
        a.download = "";
        a.click();
      },
    }),
    kindAction({
      id: "image.fullscreen",
      label: { zh: "全屏", en: "Full screen" },
      icon: Maximize2,
      run: () =>
        window.open(host.vault.resolveAssetUrl(src), "_blank", "noopener,noreferrer"),
    }),
    kindAction({
      id: "image.reset-width",
      label: { zh: "恢复原始宽度", en: "Reset width" },
      icon: Paintbrush,
      run: () =>
        editor.view.dispatch(
          editor.state.tr.setNodeMarkup(image.pos, undefined, {
            ...image.node.attrs,
            width: null,
            height: null,
          }),
        ),
    }),
  ];
}

// Containment match: any block carrying an image node (a
// paragraph wrapping an image, a list item, the embed itself)
// gains the Image kind submenu, as the old branch did.
export const imageElement: ElementDefinition = {
  type: "image",
  label: { zh: "图片", en: "Image" },
  icon: ImageIcon,
  match: (ctx) => imageTarget(ctx) !== null,
  actions: imageActions,
  click: "two-stage",
};
