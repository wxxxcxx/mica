import { apiClient } from "@/lib/api";
import { tr, type Lang } from "@/lib/i18n";

type Toast = (text: string, tone?: "info" | "error" | "success") => void;

/** Destination path for moving an entry into a folder ("" = root).
 *  Notes may pass the folder itself (the backend appends the file
 *  name); folders must pass the full new path. */
export function moveDestination(path: string, isFolder: boolean, targetFolder: string): string {
  const basename = path.split("/").pop() ?? path;
  if (isFolder) return targetFolder ? `${targetFolder}/${basename}` : basename;
  return targetFolder || basename;
}

export async function moveToFolder(
  lang: Lang,
  path: string,
  isFolder: boolean,
  targetFolder: string,
  onRefresh: () => void,
  onToast: Toast,
): Promise<void> {
  if (path === targetFolder) return;
  if (isFolder && targetFolder.startsWith(`${path}/`)) {
    onToast(tr(lang, "不能把目录移动到自己的子目录", "Cannot move a folder into itself"), "error");
    return;
  }
  try {
    await apiClient.move(path, moveDestination(path, isFolder, targetFolder));
    onToast(tr(lang, "已移动", "Moved"), "success");
    onRefresh();
  } catch (err) {
    onToast(err instanceof Error ? err.message : "Move failed", "error");
  }
}

export async function toggleFavorite(
  lang: Lang,
  path: string,
  favorite: boolean,
  onRefresh: () => void,
  onToast: Toast,
): Promise<void> {
  try {
    await apiClient.favoriteNote(path, favorite);
    onRefresh();
    onToast(
      favorite ? tr(lang, "已加入收藏", "Added to favorites") : tr(lang, "已取消收藏", "Removed from favorites"),
      "success",
    );
  } catch (err) {
    onToast(err instanceof Error ? err.message : "Favorite failed", "error");
  }
}

export async function duplicateNote(
  lang: Lang,
  path: string,
  onOpen: (path: string) => void,
  onRefresh: () => void,
  onToast: Toast,
): Promise<void> {
  try {
    const created = await apiClient.duplicateNote(path);
    onRefresh();
    onOpen(created.path);
    onToast(tr(lang, "已创建副本", "Duplicate created"), "success");
  } catch (err) {
    onToast(err instanceof Error ? err.message : "Duplicate failed", "error");
  }
}
