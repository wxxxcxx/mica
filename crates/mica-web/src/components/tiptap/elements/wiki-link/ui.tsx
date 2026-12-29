// Wikilink UI: the inline atom NodeView and the note-picker/source editor
// popover. Click behaviour lives in the shared element click matrix.
import { useRef, useState } from "react";
import { Code2, ExternalLink } from "lucide-react";
import { cn } from "@/lib/utils";
import { wikilinkClass, wikilinkUnresolvedClass } from "@/lib/homeEditorClasses";
import { tr } from "@/lib/i18n";
import { useTranslation } from "@/app/preferences";
import { useToast } from "@/lib/toast";
import { isNodeSelected, isTouchPointer, nodePos } from "../../tapmodel";
import type { EditorHostRef } from "../../host";
import { NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react";
import { Button } from "../../../ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "../../../ui/command";
import { Input } from "../../../ui/input";
import { executeElementClick } from "../../element-framework/click";
import { selectElement, type ElementEditorClose, type ElementEditorContext } from "../../element-framework/definition";
import { EditorFieldLabel, EditorFooter } from "../../element-framework/ui";
import {
  notePickerItems,
  parseWikiLinkSource,
  wikiLinkAttrsAt,
  wikiLinkEditTransaction,
  wikiLinkSourceText,
  type WikiLinkAttrs,
} from "./model";

function WikiLinkView({
  node,
  hostRef,
  editor,
  getPos,
}: ReactNodeViewProps & { hostRef: EditorHostRef }) {
  const host = hostRef.current;
  const target = String(node.attrs.target ?? "");
  const label = String(node.attrs.alias || target);
  const unresolved = !host.vault.isWikiResolved(target);
  // Pointer kind + selection state at pointerdown: by click time
  // this click may already have selected the atom, so "second tap"
  // is only observable here (same reason as tapmodel's tracker).
  const tapRef = useRef({ touch: false, wasSelected: false });
  // A click only changes the selection; the toolbar/popover is
  // a function of the resulting element selection.
  const selectAtom = (origin: "edit" | "select") => {
    const pos = nodePos(getPos);
    if (pos === null) return;
    selectElement(editor, { from: pos, to: pos + node.nodeSize }, origin);
  };
  const runClick = (event: React.MouseEvent) =>
    executeElementClick(
      "edit-first",
      event,
      {
        readOnly: hostRef.current.session.readOnly,
        touch: tapRef.current.touch,
        wasSelected: tapRef.current.wasSelected,
      },
      {
        // Missing targets prompt before creating (host.openWiki);
        // that flow is unchanged.
        activate: () => hostRef.current.ui.openWiki(target, false),
        select: () => selectAtom("select"),
        edit: () => selectAtom("edit"),
      },
    );
  return (
    <NodeViewWrapper as="span" className="mica-wikilink-wrap">
      <button
        type="button"
        className={cn(wikilinkClass, unresolved && wikilinkUnresolvedClass)}
        title={unresolved || label !== target ? target : undefined}
        onPointerDown={(event) => {
          tapRef.current = {
            touch: isTouchPointer(event),
            wasSelected: isNodeSelected(editor, nodePos(getPos)),
          };
        }}
        onMouseDown={(event) => {
          // Keep editor focus/selection ownership: the button must
          // not take focus (a blur would flush + drop the caret).
          // Shift/Alt are selection gestures — let ProseMirror see
          // them so shift-click can extend onto the atom.
          if (!event.shiftKey && !event.altKey) event.preventDefault();
        }}
        onClick={(event) => {
          runClick(event);
        }}
        onAuxClick={(event) => {
          // Middle click never reaches onClick.
          if (event.button !== 1) return;
          if (runClick(event) === "activate") event.preventDefault();
        }}
      >
        {label}
      </button>
    </NodeViewWrapper>
  );
}

type EditorProps = {
  ctx: ElementEditorContext;
  close: ElementEditorClose;
};

export function WikiLinkEditor({ ctx, close }: EditorProps) {
  const { lang } = useTranslation();
  const toast = useToast();
  const range = ctx.range;
  const [initial] = useState<WikiLinkAttrs | null>(() =>
    wikiLinkAttrsAt(ctx.editor.state, range),
  );
  const [mode, setMode] = useState<"picker" | "source">("picker");
  const [target, setTarget] = useState(initial?.target ?? "");
  const [alias, setAlias] = useState(initial?.alias ?? "");
  const [source, setSource] = useState("");
  const [error, setError] = useState("");
  // Enter commits the typed target unless the user arrowed into
  // the picker, in which case cmdk's Enter-select owns it.
  const navigatedRef = useRef(false);
  if (!initial) return null;

  const draftAttrs = (): WikiLinkAttrs | null => {
    if (mode === "source") return parseWikiLinkSource(source);
    const nextTarget = target.trim();
    if (!nextTarget) return null;
    return {
      target: nextTarget,
      alias: alias.trim() ? alias.trim() : null,
    };
  };

  /** Dispatch the edit transaction; false = refused, stay open. */
  const commit = (): WikiLinkAttrs | null => {
    const attrs = draftAttrs();
    if (!attrs) {
      setError(tr(lang, "目标不能为空", "Target must not be empty"));
      return null;
    }
    const transaction = wikiLinkEditTransaction(ctx.editor.state, range, attrs);
    if (!transaction) {
      toast(tr(lang, "双链已变化，未修改", "Link changed; not edited"), "error");
      close({ focus: "none" });
      return null;
    }
    ctx.editor.view.dispatch(transaction);
    return attrs;
  };

  const items = notePickerItems(ctx.host, target);
  const unresolved = target.trim() !== "" && !ctx.host.vault.isWikiResolved(target.trim());

  return (
    <div className="flex flex-col" aria-label={tr(lang, "编辑双链", "Edit wiki link")}>
      {mode === "picker" ? (
        <>
          <Command shouldFilter={false} label={tr(lang, "选择笔记", "Pick a note")}>
            <CommandInput
              autoFocus
              value={target}
              placeholder={tr(lang, "笔记名（可输入不存在的）", "Note name (may not exist yet)")}
              aria-label={tr(lang, "双链目标", "Wiki link target")}
              onValueChange={(value) => {
                setTarget(value);
                setError("");
                navigatedRef.current = false;
              }}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  navigatedRef.current = true;
                } else if (event.key === "Enter" && !navigatedRef.current) {
                  event.preventDefault();
                  if (commit()) close({ focus: "after" });
                }
              }}
            />
            <CommandList className="max-h-48">
              <CommandEmpty>
                {tr(lang, "没有匹配的笔记，打开时将提示创建", "No matching note; opening will offer to create it")}
              </CommandEmpty>
              <CommandGroup>
                {items.map((item) => (
                  <CommandItem
                    key={item.path}
                    value={item.path}
                    onSelect={() => {
                      setTarget(item.target);
                      setError("");
                    }}
                  >
                    <span className="min-w-0 truncate">{item.label}</span>
                    <CommandShortcut className="max-w-40 truncate">{item.detail}</CommandShortcut>
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
          <EditorFieldLabel>{tr(lang, "显示名", "Display name")}</EditorFieldLabel>
          <div className="px-2 pb-2">
            <Input
              value={alias}
              placeholder={target.trim() || tr(lang, "默认显示目标名", "Defaults to the target")}
              aria-label={tr(lang, "显示名", "Display name")}
              onChange={(event) => setAlias(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                if (commit()) close({ focus: "after" });
              }}
            />
          </div>
          {unresolved && (
            <p className="px-2 pb-2 text-xs text-muted-foreground">
              {tr(lang, "该笔记尚不存在，打开时会先询问是否创建。", "This note does not exist yet; opening it will ask before creating.")}
            </p>
          )}
        </>
      ) : (
        <div className="flex flex-col gap-1 px-2 py-2">
          <Input
            autoFocus
            value={source}
            spellCheck={false}
            aria-label={tr(lang, "双链源码", "Wiki link source")}
            onChange={(event) => {
              setSource(event.target.value);
              setError("");
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              if (commit()) close({ focus: "after" });
            }}
          />
          <p className="text-xs text-muted-foreground">{"[[目标|显示名]]"}</p>
        </div>
      )}
      {error && (
        <p role="alert" className="px-2 pb-2 text-sm text-destructive">
          {error}
        </p>
      )}
      <EditorFooter>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="mr-auto"
          onClick={() => {
            if (mode === "picker") {
              const attrs = draftAttrs();
              setSource(
                wikiLinkSourceText(attrs ?? { target: target.trim(), alias: alias || null }),
              );
              setMode("source");
            } else {
              const attrs = parseWikiLinkSource(source);
              if (!attrs) {
                setError(tr(lang, "源码里没有目标", "Source has no target"));
                return;
              }
              setTarget(attrs.target);
              setAlias(attrs.alias ?? "");
              setMode("picker");
            }
            setError("");
          }}
        >
          <Code2 className="size-3.5" />
          {mode === "picker"
            ? tr(lang, "源码", "Source")
            : tr(lang, "选择器", "Picker")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={() => {
            // Commit first so Open acts on what is on screen;
            // a missing target goes through host.openWiki, whose
            // create-note prompt is unchanged.
            const attrs = commit();
            if (!attrs) return;
            close({ focus: "none" });
            ctx.host.ui.openWiki(attrs.target, false);
          }}
        >
          <ExternalLink className="size-3.5" />
          {tr(lang, "打开", "Open")}
        </Button>
        <Button type="button" variant="ghost" size="xs" onClick={() => close({ focus: "element" })}>
          {tr(lang, "取消", "Cancel")}
        </Button>
        <Button
          type="button"
          size="xs"
          onClick={() => {
            if (commit()) close({ focus: "after" });
          }}
        >
          {tr(lang, "确定", "Done")}
        </Button>
      </EditorFooter>
    </div>
  );
}

export function makeWikiLinkView(hostRef: EditorHostRef) {
  return (props: ReactNodeViewProps) => <WikiLinkView {...props} hostRef={hostRef} />;
}
