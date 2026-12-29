import { useEffect, useMemo, useState } from "react";
import { Folder, PenLine } from "lucide-react";
import { useTranslation } from "@/app/preferences";
import { Modal } from "./ui";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export type MissingNoteTarget = {
  /** Note title (basename when the wikilink target carried a folder). */
  title: string;
  /** Preselected folder; "" is the vault root. */
  defaultFolder: string;
};

const ROOT_VALUE = "__vault_root__";

/**
 * Confirmation for an unresolved wikilink: clicking one never creates
 * a note silently — the user confirms here and picks where the note
 * goes. Cancelling creates nothing and does not navigate.
 */
export function CreateMissingNoteDialog({
  target,
  folders,
  folderIcons,
  busy,
  onClose,
  onCreate,
}: {
  target: MissingNoteTarget | null;
  folders: string[];
  folderIcons?: Record<string, string>;
  busy?: boolean;
  onClose: () => void;
  onCreate: (folder: string) => void;
}) {
  const { t } = useTranslation();
  const [folder, setFolder] = useState("");

  // Reset the picker each time a new missing target is clicked, so a
  // folder chosen for a previous prompt never leaks into this one.
  useEffect(() => {
    if (target) setFolder(target.defaultFolder);
  }, [target]);

  // The default folder may not exist yet (a [[folder/note]] target);
  // keep it selectable so confirming creates the note where the link
  // points, alongside every existing folder.
  const options = useMemo(() => {
    const all = new Set(folders);
    if (target?.defaultFolder) all.add(target.defaultFolder);
    return [...all].sort((a, b) => a.localeCompare(b));
  }, [folders, target]);

  const previewPath = target
    ? `${folder ? `${folder}/` : ""}${target.title}.md`
    : "";

  return (
    <Modal
      open={!!target}
      title={t("笔记不存在", "Note does not exist")}
      subtitle={
        target
          ? t(
              `「${target.title}」还不存在。创建后，指向它的链接就会连上。`,
              `“${target.title}” does not exist yet. Creating it will connect the links that point to it.`,
            )
          : undefined
      }
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <Button
            variant="ghost"
            type="button"
            disabled={busy}
            onClick={onClose}
          >
            {t("取消", "Cancel")}
          </Button>
          <Button
            variant="default"
            type="button"
            disabled={busy || !target}
            onClick={() => onCreate(folder)}
          >
            <PenLine className="size-3.5" />
            {busy ? t("创建中…", "Creating…") : t("创建笔记", "Create note")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2">
        <label
          htmlFor="missing-note-folder"
          className="text-xs font-semibold"
        >
          {t("创建位置", "Location")}
        </label>
        <Select
          value={folder || ROOT_VALUE}
          onValueChange={(value) =>
            setFolder(value === ROOT_VALUE ? "" : value)
          }
          disabled={busy}
        >
          <SelectTrigger id="missing-note-folder" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ROOT_VALUE}>
              <Folder className="size-4" />
              {t("库根目录", "Vault root")}
            </SelectItem>
            {options.map((option) => (
              <SelectItem key={option} value={option}>
                <span aria-hidden="true">{folderIcons?.[option] ?? "📁"}</span>
                {option}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          {t(`将创建为 ${previewPath}`, `Will be created as ${previewPath}`)}
        </p>
      </div>
    </Modal>
  );
}
