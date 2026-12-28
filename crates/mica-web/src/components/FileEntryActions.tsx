import { useCallback, useRef, useState, type ReactNode } from "react";
import {
  Copy,
  Folder,
  History,
  LayoutTemplate,
  Move,
  Pencil,
  Sparkles,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { apiClient } from "@/lib/api";
import type { VaultCollection } from "@/lib/vaultStore";
import {
  executeFileEntryIntent,
  moveTargets,
  type FileEntry,
  type FileEntryIntent,
  type FileEntryResult,
} from "@/lib/fileActions";
import { useTranslation } from "@/app/preferences";
import { cn } from "@/lib/utils";
import { ConfirmModal, Modal } from "./ui";
import { EmojiPicker } from "./EmojiPicker";
import { Input } from "./ui/input";
import { Button } from "@/components/ui/button";

/**
 * Shared file-entry actions for the sidebar tree and the files page:
 * one menu definition, one set of dialogs, one dispatch into the
 * intent core (lib/fileActions). A surface only adapts what genuinely
 * differs: rename presentation (modal vs inline row) and menu wording.
 */

export type FileEntryMenuAction =
  | "rename"
  | "move"
  | "folder-icon"
  | "delete"
  | "favorite"
  | "duplicate"
  | "history"
  | "save-template";

type DialogState =
  | { kind: "rename-folder"; path: string; value: string }
  | { kind: "rename-note"; path: string; value: string }
  | { kind: "save-template"; path: string; value: string }
  | { kind: "folder-icon"; path: string; value: string }
  | { kind: "move"; path: string; isFolder: boolean }
  | { kind: "delete"; path: string; isFolder: boolean };

export type FileEntryActions = {
  busy: boolean;
  /** The shared dialogs; render once per surface. */
  dialogs: ReactNode;
  /** Route a menu pick: opens the matching dialog, or dispatches now. */
  handleMenuAction: (entry: FileEntry, action: FileEntryMenuAction) => void;
  /** Dispatch an intent directly (inline rename/create, drag move).
   *  `busy` mirrors the old run(): dialog/inline commits disable the
   *  surface's buttons, fire-and-forget menu actions do not. */
  dispatch: (intent: FileEntryIntent, options?: { busy?: boolean }) => Promise<FileEntryResult>;
};

export function useFileEntryActions(options: {
  allFolders: string[];
  folderIcons: Record<string, string>;
  refresh: (scope?: readonly VaultCollection[]) => void;
  open: (path: string) => void;
  openHistory: (path: string) => void;
  /** Rename presentation: "modal" is handled here; "inline" hands the
   *  entry back so the surface can swap its row for an input, then
   *  dispatch the rename intent on commit. */
  renameMode: "modal" | "inline";
  onInlineRename?: (entry: FileEntry) => void;
}): FileEntryActions {
  const { t } = useTranslation();
  const { allFolders, folderIcons } = options;
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [busy, setBusy] = useState(false);
  // Latest surface callbacks behind a ref so dispatch/handleMenuAction
  // stay stable for effects and context consumers.
  const latest = useRef(options);
  latest.current = options;

  const dispatch = useCallback(
    async (
      intent: FileEntryIntent,
      dispatchOptions?: { busy?: boolean; closeDialog?: boolean },
    ): Promise<FileEntryResult> => {
      if (dispatchOptions?.busy) setBusy(true);
      try {
        const { refresh, open } = latest.current;
        const result = await executeFileEntryIntent(
          intent,
          { api: apiClient, refresh, open },
          dispatchOptions?.closeDialog ? () => setDialog(null) : undefined,
        );
        // A guarded no-op (unchanged name) still dismisses its dialog.
        if (result === "noop" && dispatchOptions?.closeDialog) setDialog(null);
        return result;
      } finally {
        if (dispatchOptions?.busy) setBusy(false);
      }
    },
    [],
  );

  const confirm = useCallback(
    (intent: FileEntryIntent) => dispatch(intent, { busy: true, closeDialog: true }),
    [dispatch],
  );

  const handleMenuAction = useCallback(
    (entry: FileEntry, action: FileEntryMenuAction) => {
      const { renameMode, onInlineRename, folderIcons, openHistory } = latest.current;
      switch (action) {
        case "rename":
          if (renameMode === "inline") onInlineRename?.(entry);
          else if (entry.isFolder)
            setDialog({ kind: "rename-folder", path: entry.path, value: entry.path.split("/").pop() ?? entry.path });
          else setDialog({ kind: "rename-note", path: entry.path, value: entry.title ?? "" });
          break;
        case "move":
          setDialog({ kind: "move", path: entry.path, isFolder: entry.isFolder });
          break;
        case "folder-icon":
          setDialog({ kind: "folder-icon", path: entry.path, value: folderIcons[entry.path] ?? "" });
          break;
        case "delete":
          setDialog({ kind: "delete", path: entry.path, isFolder: entry.isFolder });
          break;
        case "save-template":
          setDialog({
            kind: "save-template",
            path: entry.path,
            value: entry.path.split("/").pop()?.replace(/\.md$/i, "") ?? "",
          });
          break;
        case "favorite":
          void dispatch({ type: "favorite", path: entry.path, favorite: !entry.favorite });
          break;
        case "duplicate":
          void dispatch({ type: "duplicate", path: entry.path });
          break;
        case "history":
          openHistory(entry.path);
          break;
      }
    },
    [dispatch],
  );

  const textDialog =
    dialog?.kind === "rename-folder" ||
    dialog?.kind === "rename-note" ||
    dialog?.kind === "save-template" ||
    dialog?.kind === "folder-icon"
      ? dialog
      : null;

  const dialogs = (
    <>
      <Modal
        open={textDialog !== null}
        title={
          textDialog?.kind === "rename-folder"
            ? t("重命名目录", "Rename folder")
            : textDialog?.kind === "rename-note"
              ? t("重命名笔记", "Rename note")
              : textDialog?.kind === "folder-icon"
                ? t("更换目录图标", "Change folder icon")
                : t("存为模板", "Save as template")
        }
        subtitle={textDialog?.kind === "folder-icon" ? textDialog.path : undefined}
        onClose={() => setDialog(null)}
        footer={
          <>
            {textDialog?.kind === "folder-icon" && (
              <Button variant="outline"
                type="button"
                className="btn btn-outline h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent"
                disabled={busy}
                onClick={() => void confirm({ type: "folder-icon", path: textDialog.path, icon: null })}
              >
                <X className="size-3.5" /> {t("清除图标", "Clear")}
              </Button>
            )}
            <Button variant="outline" type="button" className="btn btn-outline h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto border-[color:var(--border-strong)] bg-card shadow-[var(--shadow-sm)] hover:bg-accent" onClick={() => setDialog(null)}>
              {t("取消", "Cancel")}
            </Button>
            <Button variant="default"
              type="button"
              className="btn btn-primary h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto bg-primary text-primary-foreground shadow-[var(--shadow-sm)] hover:opacity-[0.88]"
              disabled={busy || (textDialog?.kind !== "folder-icon" && !textDialog?.value.trim())}
              onClick={() => {
                if (!textDialog) return;
                if (textDialog.kind === "rename-folder")
                  void confirm({ type: "rename-folder", path: textDialog.path, name: textDialog.value });
                else if (textDialog.kind === "rename-note")
                  void confirm({ type: "rename-note", path: textDialog.path, title: textDialog.value });
                else if (textDialog.kind === "save-template")
                  void confirm({ type: "save-template", path: textDialog.path, name: textDialog.value });
                else void confirm({ type: "folder-icon", path: textDialog.path, icon: textDialog.value });
              }}
            >
              {t("保存", "Save")}
            </Button>
          </>
        }
      >
        <label className="field-label mb-[5px] block text-xs font-semibold">
          {textDialog?.kind === "rename-folder"
            ? t("新目录名称", "New folder name")
            : textDialog?.kind === "rename-note"
              ? t("新的标题（文件名保持不变）", "New title (file name stays the same)")
              : textDialog?.kind === "folder-icon"
                ? t("图标（emoji 或短文本）", "Icon (emoji or short text)")
                : t("模板名称", "Template name")}
        </label>
        <Input
          className="setting-input h-8! w-full rounded-[7px] border-[color:var(--border-strong)] bg-background px-[9px] py-0 text-[13px] text-foreground shadow-none outline-none md:text-[13px] dark:bg-background focus-visible:border-[color:var(--link)] focus-visible:shadow-[0_0_0_3px_var(--ring)] focus-visible:ring-0 disabled:bg-muted disabled:opacity-55"
          value={textDialog?.value ?? ""}
          onChange={(event) => {
            if (textDialog) setDialog({ ...textDialog, value: event.target.value });
          }}
          autoFocus
          placeholder={textDialog?.kind === "folder-icon" ? "📁" : undefined}
          maxLength={textDialog?.kind === "folder-icon" ? 16 : undefined}
        />
        {textDialog?.kind === "folder-icon" && (
          <EmojiPicker
            value={textDialog.value}
            onPick={(emoji) => setDialog({ ...textDialog, value: emoji })}
          />
        )}
      </Modal>

      <Modal open={dialog?.kind === "move"} title={t("移动到", "Move to")} onClose={() => setDialog(null)}>
        <div className="move-list">
          <button
            type="button"
            className="move-item"
            disabled={busy}
            onClick={() => {
              if (dialog?.kind !== "move") return;
              void confirm({ type: "move", path: dialog.path, isFolder: dialog.isFolder, targetFolder: "" });
            }}
          >
            <Folder className="size-4" /> {t("库根目录", "Vault root")}
          </button>
          {dialog?.kind === "move" &&
            moveTargets(allFolders, dialog.path, dialog.isFolder).map((folder) => (
              <button
                key={folder}
                type="button"
                className="move-item"
                disabled={busy}
                onClick={() =>
                  void confirm({ type: "move", path: dialog.path, isFolder: dialog.isFolder, targetFolder: folder })
                }
              >
                <span>{folderIcons[folder] ?? "📁"}</span> {folder}
              </button>
            ))}
        </div>
      </Modal>

      <ConfirmModal
        open={dialog?.kind === "delete"}
        title={t("移到回收站", "Move to trash")}
        message={t("移到回收站后可以随时恢复。", "You can restore it from the trash at any time.")}
        confirmLabel={t("移到回收站", "Move to trash")}
        danger
        busy={busy}
        onClose={() => setDialog(null)}
        onConfirm={() =>
          dialog?.kind === "delete"
            ? confirm({ type: "delete", path: dialog.path, isFolder: dialog.isFolder })
            : undefined
        }
      />
    </>
  );

  return { busy, dialogs, handleMenuAction, dispatch };
}

/**
 * The one entry menu. `variant` only carries the wording/order each
 * surface already had; the action set is identical.
 */
export function FileEntryMenuItems({
  entry,
  variant,
  onSelect,
}: {
  entry: FileEntry;
  variant: "tree" | "files";
  onSelect: (action: FileEntryMenuAction) => void;
}) {
  const { t } = useTranslation();
  const item = (action: FileEntryMenuAction, icon: ReactNode, label: string, danger?: boolean) => (
    <button
      type="button"
      className={cn("menu-item", danger && "danger")}
      onClick={() => onSelect(action)}
    >
      {icon} {label}
    </button>
  );
  const rename = item(
    "rename",
    <Pencil className="size-3.5" />,
    entry.isFolder
      ? variant === "tree"
        ? t("重命名", "Rename")
        : t("重命名目录", "Rename folder")
      : variant === "tree"
        ? t("重命名标题", "Rename title")
        : t("重命名", "Rename"),
  );
  const move = item(
    "move",
    <Move className="size-3.5" />,
    variant === "tree"
      ? t("移动", "Move")
      : entry.isFolder
        ? t("移动目录到…", "Move folder to…")
        : t("移动到目录…", "Move to folder…"),
  );
  const icon = item("folder-icon", <Sparkles className="size-3.5" />, t("更换图标", "Change icon"));
  const remove = item(
    "delete",
    <Trash2 className="size-3.5" />,
    entry.isFolder ? t("删除目录", "Delete folder") : t("移到回收站", "Move to trash"),
    true,
  );

  if (entry.isFolder) {
    return variant === "tree" ? (
      <>
        {rename}
        {move}
        {icon}
        <div className="menu-sep" />
        {remove}
      </>
    ) : (
      <>
        {rename}
        {icon}
        {move}
        <div className="menu-sep" />
        {remove}
      </>
    );
  }
  return (
    <>
      {rename}
      {move}
      {item(
        "favorite",
        <Star className={cn("size-3.5", entry.favorite && "fill-current text-[var(--brand3)]")} />,
        entry.favorite ? t("取消收藏", "Remove favorite") : t("加入收藏", "Add favorite"),
      )}
      {item("duplicate", <Copy className="size-3.5" />, t("创建副本", "Duplicate"))}
      {item("history", <History className="size-3.5" />, t("版本历史", "Version history"))}
      {item("save-template", <LayoutTemplate className="size-3.5" />, t("存为模板", "Save as template"))}
      <div className="menu-sep" />
      {remove}
    </>
  );
}
