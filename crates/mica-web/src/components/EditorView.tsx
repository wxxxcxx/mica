import { useEffect, useMemo, useRef, useState } from "react";
import {
  Bold,
  Code,
  Copy,
  CornerDownLeft,
  FileCode2,
  GripVertical,
  Heading2,
  Italic,
  Link,
  List,
  MoreHorizontal,
  Pencil,
  Plus,
  Quote,
  Save,
  Trash2,
  Type,
  X,
  CheckSquare,
} from "lucide-react";
import { apiClient, ApiError, encodePath } from "@/lib/api";
import type { AttachmentInfo, NoteDetail, NoteSummary } from "@/lib/types";
import type { Lang } from "@/lib/i18n";
import { tr } from "@/lib/i18n";
import type { Prefs } from "@/lib/prefs";
import { matchesShortcut } from "@/lib/prefs";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { IconButton, Modal } from "./ui";
import {
  isTaskLine,
  joinBlocks,
  renderInline,
  splitBlocks,
  stripFrontmatter,
  taskCountBefore,
} from "@/lib/markdown";
import type { SaveState } from "./Topbar";

type SelectionMenu = { x: number; y: number; target: "source" | "block" };
type WikiCompletion = {
  start: number;
  end: number;
  query: string;
  embed: boolean;
  x: number;
  y: number;
  target: "source" | "block";
};

export function EditorView({
  lang,
  prefs,
  note,
  allNotes,
  attachments,
  onSaved,
  onOpenNote,
  onWiki,
  onOpenTag,
  onToast,
  onReload,
  onOpenHistory,
  onSaveStateChange,
}: {
  lang: Lang;
  prefs: Prefs;
  note: NoteDetail;
  allNotes: NoteSummary[];
  attachments: AttachmentInfo[];
  onSaved: (updated: NoteDetail) => void;
  onOpenNote: (path: string) => void;
  onWiki: (target: string, embed: boolean) => void;
  onOpenTag: (tag: string) => void;
  onToast: (text: string, tone?: "info" | "error" | "success") => void;
  onReload: () => void;
  onOpenHistory: () => void;
  onSaveStateChange: (state: SaveState) => void;
}) {
  const originalBody = useMemo(() => stripFrontmatter(note.content), [note.content]);
  const [title, setTitle] = useState(note.title);
  const [icon, setIcon] = useState(note.icon ?? "");
  const [cover, setCover] = useState(note.cover ?? "");
  const [tags, setTags] = useState<string[]>(note.tags);
  const [aliases, setAliases] = useState<string[]>(note.aliases ?? []);
  const [tagInput, setTagInput] = useState("");
  const [aliasInput, setAliasInput] = useState("");
  const [body, setBody] = useState(originalBody);
  const [sourceMode, setSourceMode] = useState(false);
  const [editingBlock, setEditingBlock] = useState<number | null>(null);
  const [draftBlock, setDraftBlock] = useState("");
  const [addingBlock, setAddingBlock] = useState(false);
  const [newBlock, setNewBlock] = useState("");
  const [blockMenu, setBlockMenu] = useState<number | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [conflict, setConflict] = useState(false);
  const [selectionMenu, setSelectionMenu] = useState<SelectionMenu | null>(null);
  const [completion, setCompletion] = useState<WikiCompletion | null>(null);
  const [expectedHash, setExpectedHash] = useState(note.content_hash);
  const sourceRef = useRef<HTMLTextAreaElement>(null);
  const blockRef = useRef<HTMLTextAreaElement>(null);
  const [propsOpen, setPropsOpen] = useState(true);

  const blocks = useMemo(() => splitBlocks(body), [body]);
  const dirty =
    title !== note.title ||
    icon !== (note.icon ?? "") ||
    cover !== (note.cover ?? "") ||
    JSON.stringify(tags) !== JSON.stringify(note.tags) ||
    JSON.stringify(aliases) !== JSON.stringify(note.aliases ?? []) ||
    body !== originalBody;

  useEffect(() => {
    setTitle(note.title);
    setIcon(note.icon ?? "");
    setCover(note.cover ?? "");
    setTags(note.tags);
    setAliases(note.aliases ?? []);
    setBody(stripFrontmatter(note.content));
    setExpectedHash(note.content_hash);
    setEditingBlock(null);
    setAddingBlock(false);
    setBlockMenu(null);
    setConflict(false);
    setSaveState("saved");
  }, [note.path, note.content_hash]);

  useEffect(() => {
    setSaveState(dirty ? "dirty" : "saved");
  }, [dirty]);

  useEffect(() => {
    onSaveStateChange(saveState);
  }, [saveState, onSaveStateChange]);

  async function save(overwrite = false) {
    if (saveState === "saving") return;
    setSaveState("saving");
    try {
      const frontmatter: Record<string, unknown> = {};
      if (title.trim() && title.trim() !== note.title) frontmatter.title = title.trim();
      const addedTags = tags.filter((tag) => !note.tags.includes(tag));
      const removedTags = note.tags.filter((tag) => !tags.includes(tag));
      if (addedTags.length) frontmatter.add_tags = addedTags;
      if (removedTags.length) frontmatter.remove_tags = removedTags;
      const originalAliases = note.aliases ?? [];
      const addedAliases = aliases.filter((alias) => !originalAliases.includes(alias));
      const removedAliases = originalAliases.filter((alias) => !aliases.includes(alias));
      if (addedAliases.length) frontmatter.add_aliases = addedAliases;
      if (removedAliases.length) frontmatter.remove_aliases = removedAliases;
      if (cover !== (note.cover ?? "")) frontmatter.cover = cover.trim() ? cover.trim() : null;
      if (icon !== (note.icon ?? "")) frontmatter.icon = icon.trim() ? icon.trim() : null;
      const payload: {
        frontmatter?: Record<string, unknown>;
        body?: string;
        expected_hash?: string;
      } = {};
      if (Object.keys(frontmatter).length > 0) payload.frontmatter = frontmatter;
      if (body !== originalBody) payload.body = body;
      if (!overwrite && expectedHash) payload.expected_hash = expectedHash;
      if (!payload.frontmatter && payload.body === undefined) {
        setSaveState("saved");
        return;
      }
      const updated = await apiClient.patchNote(note.path, payload);
      setExpectedHash(updated.content_hash);
      onSaved(updated);
      setSaveState("saved");
      setConflict(false);
      onToast(tr(lang, "已保存", "Saved"), "success");
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setConflict(true);
        setSaveState("error");
      } else {
        setSaveState("error");
        onToast(err instanceof Error ? err.message : "Save failed", "error");
      }
    }
  }

  useEffect(() => {
    if (!dirty || saveState === "saving" || saveState === "error" || conflict) return;
    const timer = window.setTimeout(() => {
      void save();
    }, 1600);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty, title, tags, aliases, cover, icon, body, saveState, conflict]);

  async function toggleTask(index: number, checked: boolean) {
    try {
      const updated = await apiClient.patchNote(note.path, {
        toggle_task: { index, checked },
        expected_hash: expectedHash,
      });
      setExpectedHash(updated.content_hash);
      onSaved(updated);
      onToast(
        tr(lang, checked ? "已勾选待办" : "已取消勾选", checked ? "Task checked" : "Task unchecked"),
        "success",
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) setConflict(true);
      else onToast(err instanceof Error ? err.message : "Task update failed", "error");
    }
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (matchesShortcut(event, prefs.shortcuts.save)) {
        event.preventDefault();
        void save();
      } else if (matchesShortcut(event, prefs.shortcuts.markdownSource)) {
        event.preventDefault();
        setSourceMode((v) => !v);
        setEditingBlock(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  function commitBlock(index: number) {
    const next = [...blocks];
    next[index] = draftBlock;
    setBody(joinBlocks(next));
    setEditingBlock(null);
  }

  function moveBlock(index: number, delta: number) {
    const target = index + delta;
    if (target < 0 || target >= blocks.length) return;
    const next = [...blocks];
    [next[index], next[target]] = [next[target], next[index]];
    setBody(joinBlocks(next));
    setBlockMenu(null);
  }

  function duplicateBlock(index: number) {
    const next = [...blocks];
    next.splice(index + 1, 0, blocks[index]);
    setBody(joinBlocks(next));
    setBlockMenu(null);
  }

  function deleteBlock(index: number) {
    const next = blocks.filter((_, i) => i !== index);
    setBody(joinBlocks(next));
    setBlockMenu(null);
  }

  function convertBlock(index: number, prefix: string) {
    const raw = blocks[index].split("\n");
    const first = raw[0].replace(/^(#{1,6}\s+|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|>\s+|```\w*\s*)/, "");
    raw[0] = `${prefix}${first}`;
    const next = [...blocks];
    next[index] = raw.join("\n");
    setBody(joinBlocks(next));
    setBlockMenu(null);
  }

  function addBlock() {
    const text = newBlock.trim();
    if (!text) {
      setAddingBlock(false);
      return;
    }
    setBody(joinBlocks([...blocks, text]));
    setNewBlock("");
    setAddingBlock(false);
  }

  function trackSelection(target: "source" | "block", event: React.MouseEvent | React.KeyboardEvent) {
    const textarea = target === "source" ? sourceRef.current : blockRef.current;
    if (!textarea) return;
    const { selectionStart, selectionEnd } = textarea;
    if (selectionStart === selectionEnd) {
      setSelectionMenu(null);
      return;
    }
    const x = "clientX" in event ? event.clientX : textarea.getBoundingClientRect().left + 80;
    const y = "clientY" in event ? event.clientY : textarea.getBoundingClientRect().top + 24;
    setSelectionMenu({ x, y: Math.max(60, y - 44), target });
  }

  function wrapSelection(before: string, after: string) {
    const target = selectionMenu?.target;
    if (!target) return;
    const textarea = target === "source" ? sourceRef.current : blockRef.current;
    if (!textarea) return;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const value = textarea.value;
    const next = `${value.slice(0, start)}${before}${value.slice(start, end)}${after}${value.slice(end)}`;
    if (target === "source") setBody(next);
    else setDraftBlock(next);
    setSelectionMenu(null);
    requestAnimationFrame(() => {
      textarea.focus();
      textarea.setSelectionRange(start + before.length, end + before.length);
    });
  }

  function detectCompletion(target: "source" | "block", event: React.KeyboardEvent | React.MouseEvent) {
    if (!prefs.wikiComplete) {
      setCompletion(null);
      return;
    }
    const textarea = target === "source" ? sourceRef.current : blockRef.current;
    if (!textarea) return;
    const cursor = textarea.selectionStart;
    const before = textarea.value.slice(0, cursor);
    const match = before.match(/(!?)\[\[([^\]\n]*)$/);
    if (!match) {
      setCompletion(null);
      return;
    }
    const embed = match[1] === "!";
    const query = match[2];
    const start = cursor - match[0].length;
    const rect = textarea.getBoundingClientRect();
    const x = "clientX" in event ? event.clientX : rect.left + 24;
    const y = "clientY" in event ? event.clientY : rect.top + 24;
    setCompletion({ start, end: cursor, query, embed, x, y: y + 18, target });
  }

  function insertCompletion(value: string) {
    if (!completion) return;
    const textarea = completion.target === "source" ? sourceRef.current : blockRef.current;
    if (!textarea) return;
    const current = textarea.value;
    const next = `${current.slice(0, completion.start)}${value}${current.slice(completion.end)}`;
    if (completion.target === "source") setBody(next);
    else setDraftBlock(next);
    const cursor = completion.start + value.length;
    setCompletion(null);
    requestAnimationFrame(() => {
      textarea.focus();
      textarea.setSelectionRange(cursor, cursor);
    });
  }

  const completionCandidates = useMemo(() => {
    if (!completion) return { notes: [] as NoteSummary[], attachments: [] as AttachmentInfo[] };
    const q = completion.query.toLowerCase();
    if (completion.embed) {
      return {
        notes: [],
        attachments: attachments
          .filter((item) => item.path.toLowerCase().includes(q) || item.path.split("/").pop()?.toLowerCase().includes(q))
          .slice(0, 8),
      };
    }
    const notes = allNotes
      .filter((item) => {
        if (item.path === note.path) return false;
        return (
          item.title.toLowerCase().includes(q) ||
          item.path.toLowerCase().includes(q) ||
          (item.aliases ?? []).some((alias) => alias.toLowerCase().includes(q))
        );
      })
      .slice(0, 8);
    return { notes, attachments: [] as AttachmentInfo[] };
  }, [completion, allNotes, attachments, note.path]);

  const coverSrc = cover.startsWith("http://") || cover.startsWith("https://")
    ? cover
    : `/api/asset/${encodePath(cover)}`;

  return (
    <div className="editor-view">
      <div className="editor-toolbar">
        <div className="editor-meta">
          <span>{tr(lang, "创建", "Created")} {formatDateTime(note.created, prefs)}</span>
          <span>{tr(lang, "更新", "Updated")} {formatDateTime(note.updated, prefs)}</span>
        </div>
        <div className="editor-toolbar-actions">
          <button type="button" className="btn btn-ghost btn-xs" onClick={() => setPropsOpen((v) => !v)}>
            {tr(lang, "属性", "Properties")}
          </button>
          <button type="button" className="btn btn-ghost btn-xs" onClick={onOpenHistory}>
            {tr(lang, "历史", "History")}
          </button>
          <button
            type="button"
            className={cn("btn btn-ghost btn-xs", sourceMode && "active")}
            onClick={() => {
              setSourceMode((v) => !v);
              setEditingBlock(null);
            }}
          >
            <FileCode2 className="size-3.5" />
            {sourceMode ? tr(lang, "块编辑", "Blocks") : tr(lang, "源码模式", "Source")}
          </button>
          <button type="button" className="btn btn-primary btn-xs" onClick={() => void save()} disabled={!dirty || saveState === "saving"}>
            <Save className="size-3.5" /> {tr(lang, "保存", "Save")}
          </button>
        </div>
      </div>

      <div className="editor-scroll">
        <article className="editor-page" style={{ maxWidth: prefs.pageWidth === "narrow" ? 680 : prefs.pageWidth === "wide" ? 920 : 780 }}>
          {prefs.showCover && cover && (
            <div className="cover">
              <img src={coverSrc} alt="" onError={(e) => ((e.target as HTMLImageElement).style.display = "none")} />
              <div className="cover-actions">
                <button type="button" className="btn btn-xs" onClick={() => setCover("")}>
                  {tr(lang, "移除封面", "Remove cover")}
                </button>
              </div>
            </div>
          )}

          <div className="editor-head">
            <input
              className="page-icon-input"
              value={icon}
              onChange={(e) => setIcon(e.target.value)}
              placeholder="🪨"
              aria-label={tr(lang, "页面图标", "Page icon")}
              maxLength={8}
            />
            <input
              className="title-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={tr(lang, "无标题", "Untitled")}
              aria-label={tr(lang, "标题", "Title")}
            />
          </div>

          {propsOpen && (
            <div className="props">
              <div className="prop-row">
                <span className="prop-label">{tr(lang, "标签", "Tags")}</span>
                <div className="prop-values">
                  {tags.map((tag) => (
                    <span key={tag} className="tag-chip">
                      #{tag}
                      <button type="button" onClick={() => setTags((list) => list.filter((item) => item !== tag))} aria-label="Remove tag">
                        <X className="size-3" />
                      </button>
                    </span>
                  ))}
                  <input
                    className="prop-input"
                    value={tagInput}
                    onChange={(e) => setTagInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && tagInput.trim()) {
                        e.preventDefault();
                        const value = tagInput.trim().replace(/^#/, "");
                        if (value && !tags.includes(value)) setTags((list) => [...list, value]);
                        setTagInput("");
                      }
                    }}
                    placeholder={tr(lang, "添加标签", "Add tag")}
                  />
                </div>
              </div>
              <div className="prop-row">
                <span className="prop-label">{tr(lang, "别名", "Aliases")}</span>
                <div className="prop-values">
                  {aliases.map((alias) => (
                    <span key={alias} className="tag-chip alias-chip">
                      {alias}
                      <button type="button" onClick={() => setAliases((list) => list.filter((item) => item !== alias))} aria-label="Remove alias">
                        <X className="size-3" />
                      </button>
                    </span>
                  ))}
                  <input
                    className="prop-input"
                    value={aliasInput}
                    onChange={(e) => setAliasInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && aliasInput.trim()) {
                        e.preventDefault();
                        const value = aliasInput.trim();
                        if (!aliases.includes(value)) setAliases((list) => [...list, value]);
                        setAliasInput("");
                      }
                    }}
                    placeholder={tr(lang, "添加别名", "Add alias")}
                  />
                </div>
              </div>
              <div className="prop-row">
                <span className="prop-label">{tr(lang, "封面", "Cover")}</span>
                <input
                  className="prop-input wide"
                  value={cover}
                  onChange={(e) => setCover(e.target.value)}
                  placeholder={tr(lang, "附件路径或图片链接", "Attachment path or image URL")}
                />
              </div>
              <div className="prop-row">
                <span className="prop-label">{tr(lang, "图标", "Icon")}</span>
                <input
                  className="prop-input"
                  value={icon}
                  onChange={(e) => setIcon(e.target.value)}
                  placeholder="🪨"
                  maxLength={16}
                />
                <span className="prop-label ml-4">{tr(lang, "文件", "File")}</span>
                <span className="mono prop-path">{note.path}</span>
              </div>
            </div>
          )}

          {sourceMode ? (
            <textarea
              ref={sourceRef}
              className="source-editor"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              onMouseUp={(e) => {
                detectCompletion("source", e);
                trackSelection("source", e);
              }}
              onKeyUp={(e) => {
                detectCompletion("source", e);
                trackSelection("source", e);
              }}
              spellCheck={prefs.spellcheck}
              aria-label={tr(lang, "Markdown 源码", "Markdown source")}
            />
          ) : (
            <div className="blocks">
              {blocks.map((block, index) => (
                <div key={`${index}-${block.slice(0, 12)}`} className={cn("block-row", editingBlock === index && "editing")}>
                  <div className="block-handle">
                    <button
                      type="button"
                      className="handle-btn"
                      title={tr(lang, "块菜单", "Block menu")}
                      onClick={() => setBlockMenu(blockMenu === index ? null : index)}
                    >
                      <GripVertical className="size-4" />
                    </button>
                    {blockMenu === index && (
                      <div className="dropdown context-menu block-menu" role="menu">
                        <button type="button" className="menu-item" onClick={() => { setDraftBlock(block); setEditingBlock(index); setBlockMenu(null); }}>
                          <Pencil className="size-3.5" /> {tr(lang, "编辑", "Edit")}
                        </button>
                        <button type="button" className="menu-item" onClick={() => moveBlock(index, -1)}>
                          <CornerDownLeft className="size-3.5 rotate-180" /> {tr(lang, "上移", "Move up")}
                        </button>
                        <button type="button" className="menu-item" onClick={() => moveBlock(index, 1)}>
                          <CornerDownLeft className="size-3.5" /> {tr(lang, "下移", "Move down")}
                        </button>
                        <button type="button" className="menu-item" onClick={() => duplicateBlock(index)}>
                          <Copy className="size-3.5" /> {tr(lang, "复制块", "Duplicate")}
                        </button>
                        <div className="menu-sep" />
                        <button type="button" className="menu-item" onClick={() => convertBlock(index, "## ")}>
                          <Heading2 className="size-3.5" /> {tr(lang, "转为标题", "Turn into heading")}
                        </button>
                        <button type="button" className="menu-item" onClick={() => convertBlock(index, "- [ ] ")}>
                          <CheckSquare className="size-3.5" /> {tr(lang, "转为待办", "Turn into task")}
                        </button>
                        <button type="button" className="menu-item" onClick={() => convertBlock(index, "- ")}>
                          <List className="size-3.5" /> {tr(lang, "转为列表", "Turn into list")}
                        </button>
                        <button type="button" className="menu-item" onClick={() => convertBlock(index, "> ")}>
                          <Quote className="size-3.5" /> {tr(lang, "转为引用", "Turn into quote")}
                        </button>
                        <div className="menu-sep" />
                        <button type="button" className="menu-item danger" onClick={() => deleteBlock(index)}>
                          <Trash2 className="size-3.5" /> {tr(lang, "删除块", "Delete block")}
                        </button>
                      </div>
                    )}
                  </div>
                  {editingBlock === index ? (
                    <textarea
                      ref={blockRef}
                      className="block-editor"
                      value={draftBlock}
                      autoFocus
                      onChange={(e) => setDraftBlock(e.target.value)}
                      onBlur={() => commitBlock(index)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          setEditingBlock(null);
                        } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                          e.preventDefault();
                          commitBlock(index);
                        }
                      }}
                      onMouseUp={(e) => {
                        detectCompletion("block", e);
                        trackSelection("block", e);
                      }}
                      onKeyUp={(e) => {
                        detectCompletion("block", e);
                        trackSelection("block", e);
                      }}
                      spellCheck={prefs.spellcheck}
                    />
                  ) : (
                    <BlockContent
                      block={block}
                      blockIndex={index}
                      blocks={blocks}
                      onDoubleClick={() => {
                        setDraftBlock(block);
                        setEditingBlock(index);
                      }}
                      onWiki={onWiki}
                      onTag={onOpenTag}
                      onToggleTask={toggleTask}
                    />
                  )}
                </div>
              ))}

              {blocks.length === 0 && (
                <p className="editor-placeholder">
                  {tr(lang, "开始写点什么吧。输入 [[ 链接笔记，输入 # 添加标签。", "Start writing. Type [[ to link a note or # to add a tag.")}
                </p>
              )}

              {addingBlock ? (
                <div className="add-block">
                  <textarea
                    className="block-editor"
                    value={newBlock}
                    autoFocus
                    onChange={(e) => setNewBlock(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") setAddingBlock(false);
                      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                        e.preventDefault();
                        addBlock();
                      }
                    }}
                    placeholder={tr(lang, "输入内容；以 / 打开块类型", "Type here; start with / for block types")}
                    spellCheck={prefs.spellcheck}
                  />
                  {prefs.mdShortcuts && newBlock.startsWith("/") && (
                    <div className="slash-menu">
                      {[
                        ["/h2 ", <Heading2 key="h" className="size-3.5" />, tr(lang, "二级标题", "Heading 2")],
                        ["/todo ", <CheckSquare key="t" className="size-3.5" />, tr(lang, "待办", "To-do")],
                        ["/list ", <List key="l" className="size-3.5" />, tr(lang, "列表", "List")],
                        ["/quote ", <Quote key="q" className="size-3.5" />, tr(lang, "引用", "Quote")],
                        ["/code ", <Code key="c" className="size-3.5" />, tr(lang, "代码块", "Code block")],
                        ["", <Type key="p" className="size-3.5" />, tr(lang, "正文", "Text")],
                      ].map(([prefix, icon, label]) => (
                        <button
                          key={String(label)}
                          type="button"
                          className="menu-item"
                          onClick={() => {
                            const rest = newBlock.replace(/^\/\S*\s?/, "");
                            if (prefix === "/code ") setNewBlock(`\`\`\`\n${rest}\n\`\`\``);
                            else if (prefix === "/h2 ") setNewBlock(`## ${rest}`);
                            else if (prefix === "/todo ") setNewBlock(`- [ ] ${rest}`);
                            else if (prefix === "/list ") setNewBlock(`- ${rest}`);
                            else if (prefix === "/quote ") setNewBlock(`> ${rest}`);
                            else setNewBlock(rest);
                          }}
                        >
                          {icon} {label}
                        </button>
                      ))}
                      <div className="menu-sep" />
                      <button type="button" className="menu-item" disabled>
                        <MoreHorizontal className="size-3.5" /> {tr(lang, "Mermaid 图", "Mermaid diagram")}
                        <span className="scope-badge ml-auto">{tr(lang, "即将推出", "Coming soon")}</span>
                      </button>
                    </div>
                  )}
                  <div className="add-block-actions">
                    <button type="button" className="btn btn-primary btn-xs" onClick={addBlock}>
                      {tr(lang, "添加块", "Add block")}
                    </button>
                    <button type="button" className="btn btn-ghost btn-xs" onClick={() => { setAddingBlock(false); setNewBlock(""); }}>
                      {tr(lang, "取消", "Cancel")}
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  className="add-block-btn"
                  onClick={() => {
                    setAddingBlock(true);
                    setNewBlock("");
                  }}
                >
                  <Plus className="size-4" /> {tr(lang, "添加块", "Add a block")}
                </button>
              )}
            </div>
          )}

          {(note.backlinks?.length ?? 0) > 0 && (
            <div className="backlinks-inline">
              <h3>{tr(lang, "反向链接", "Backlinks")}</h3>
              {note.backlinks.map((source) => (
                <button key={source} type="button" className="backlink-item" onClick={() => onOpenNote(source)}>
                  <span className="backlink-icon">↗</span>
                  <span className="mono">{source}</span>
                </button>
              ))}
            </div>
          )}
        </article>
      </div>

      {selectionMenu && (
        <div className="sel-toolbar" style={{ left: selectionMenu.x, top: selectionMenu.y }}>
          <button type="button" title="Bold" onClick={() => wrapSelection("**", "**")}><Bold className="size-3.5" /></button>
          <button type="button" title="Italic" onClick={() => wrapSelection("*", "*")}><Italic className="size-3.5" /></button>
          <button type="button" title="Inline code" onClick={() => wrapSelection("`", "`")}><Code className="size-3.5" /></button>
          <button type="button" title="Link" onClick={() => wrapSelection("[", "](https://)")}><Link className="size-3.5" /></button>
          <button type="button" title="Wiki link" onClick={() => wrapSelection("[[", "]]")}>[[ ]]</button>
        </div>
      )}

      {completion && (
        <div className="completion-menu" style={{ left: completion.x, top: completion.y }}>
          {completionCandidates.notes.map((candidate) => (
            <button
              key={candidate.path}
              type="button"
              className="menu-item"
              onClick={() => insertCompletion(`[[${candidate.title || candidate.path.replace(/\.md$/i, "")}]]`)}
            >
              <span className="truncate">{candidate.title || candidate.path}</span>
              <span className="ml-auto mono text-xs opacity-60">{candidate.path}</span>
            </button>
          ))}
          {completionCandidates.attachments.map((item) => (
            <button
              key={item.path}
              type="button"
              className="menu-item"
              onClick={() => insertCompletion(`![[${item.path}]]`)}
            >
              <span className="truncate">{item.path.split("/").pop()}</span>
              <span className="ml-auto mono text-xs opacity-60">{item.path}</span>
            </button>
          ))}
          {completionCandidates.notes.length === 0 && completionCandidates.attachments.length === 0 && (
            <button
              type="button"
              className="menu-item"
              onClick={() => insertCompletion(`${completion.embed ? "![[" : "[["}${completion.query}]]`)}
            >
              {tr(lang, `创建链接：${completion.query || "新笔记"}`, `Link: ${completion.query || "new note"}`)}
            </button>
          )}
        </div>
      )}

      <Modal
        open={conflict}
        title={tr(lang, "笔记已在别处修改", "This note changed elsewhere")}
        onClose={() => setConflict(false)}
        footer={
          <>
            <button type="button" className="btn btn-outline" onClick={() => { setConflict(false); onReload(); }}>
              {tr(lang, "载入最新内容", "Load latest")}
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => {
                setConflict(false);
                void save(true);
              }}
            >
              {tr(lang, "用当前内容覆盖", "Overwrite with mine")}
            </button>
          </>
        }
      >
        <p className="text-sm text-[var(--muted-foreground)]">
          {tr(
            lang,
            "这篇笔记在你编辑期间被其他程序或窗口修改了。你可以先载入最新内容，或选择用当前编辑内容覆盖。",
            "The note was changed by another program or window while you were editing. Load the latest version, or overwrite it with your edits.",
          )}
        </p>
      </Modal>
    </div>
  );
}

function BlockContent({
  block,
  blockIndex,
  blocks,
  onDoubleClick,
  onWiki,
  onTag,
  onToggleTask,
}: {
  block: string;
  blockIndex: number;
  blocks: string[];
  onDoubleClick: () => void;
  onWiki: (target: string, embed: boolean) => void;
  onTag: (tag: string) => void;
  onToggleTask: (index: number, checked: boolean) => void;
}) {
  const lines = block.split("\n");
  const first = lines[0];
  const handlers = { onWiki, onTag };
  const heading = first.match(/^(#{1,6})\s+(.*)$/);
  if (heading) {
    const level = heading[1].length;
    const content = renderInline(heading[2], handlers, `h-${blockIndex}`);
    const rest = lines.slice(1).join("\n");
    if (level === 1) return <h1 className="blk-h1" data-heading-index={blockIndex} onDoubleClick={onDoubleClick}>{content}</h1>;
    if (level === 2) return <h2 className="blk-h2" data-heading-index={blockIndex} onDoubleClick={onDoubleClick}>{content}</h2>;
    return <h3 className="blk-h3" data-heading-index={blockIndex} onDoubleClick={onDoubleClick}>{content}{rest && <span className="block-rest">{rest}</span>}</h3>;
  }
  if (first.trimStart().startsWith("```") || first.trimStart().startsWith("~~~")) {
    const langName = first.trim().slice(3).trim();
    const code = lines.slice(1, lines[lines.length - 1]?.trim().startsWith("```") ? -1 : undefined).join("\n");
    return (
      <div className="code-block" onDoubleClick={onDoubleClick}>
        {langName && <span className="code-lang mono">{langName}</span>}
        <pre><code>{code}</code></pre>
      </div>
    );
  }
  if (first.startsWith("> ")) {
    return (
      <blockquote className="blk-quote" onDoubleClick={onDoubleClick}>
        {lines.map((line, i) => (
          <p key={i}>{renderInline(line.replace(/^>\s?/, ""), handlers, `q-${blockIndex}-${i}`)}</p>
        ))}
      </blockquote>
    );
  }
  if (lines.some((line) => isTaskLine(line))) {
    const baseIndex = taskCountBefore(blocks, blockIndex);
    let taskOffset = 0;
    return (
      <div className="blk-tasks" onDoubleClick={onDoubleClick}>
        {lines.map((line, i) => {
          const task = isTaskLine(line);
          if (!task) {
            return <p key={i}>{renderInline(line, handlers, `t-${blockIndex}-${i}`)}</p>;
          }
          const taskIndex = baseIndex + taskOffset;
          taskOffset += 1;
          return (
            <label key={i} className={cn("task-line", task.checked && "done")}>
              <input
                type="checkbox"
                checked={task.checked}
                onChange={(e) => {
                  e.stopPropagation();
                  onToggleTask(taskIndex, e.target.checked);
                }}
                onClick={(e) => e.stopPropagation()}
              />
              <span>{renderInline(task.text, handlers, `t-${blockIndex}-${i}`)}</span>
            </label>
          );
        })}
      </div>
    );
  }
  if (/^\s*[-*+]\s+/.test(first) || /^\s*\d+\.\s+/.test(first)) {
    return (
      <ul className="blk-list" onDoubleClick={onDoubleClick}>
        {lines.map((line, i) => {
          const ordered = /^\s*\d+\.\s+/.test(line);
          const text = line.replace(/^\s*(?:[-*+]|\d+\.)\s+/, "");
          return (
            <li key={i} className={ordered ? "ordered" : undefined}>
              {renderInline(text, handlers, `l-${blockIndex}-${i}`)}
            </li>
          );
        })}
      </ul>
    );
  }
  return (
    <p className="blk-p" onDoubleClick={onDoubleClick}>
      {lines.map((line, i) => (
        <span key={i}>
          {renderInline(line, handlers, `p-${blockIndex}-${i}`)}
          {i < lines.length - 1 && <br />}
        </span>
      ))}
    </p>
  );
}

export function EditorEmpty({ lang }: { lang: Lang }) {
  return (
    <div className="editor-empty">
      <h2>{tr(lang, "选择一篇笔记开始编辑", "Choose a note to start editing")}</h2>
      <p>{tr(lang, "或者从搜索面板新建一篇。", "Or create a new note from the search palette.")}</p>
    </div>
  );
}

export { IconButton };
