# Tiptap 迁移原型验证与功能缺口盘点

状态：迁移已完成，切换决策见 ADR 0019。2026-12-25 旧编辑器与双跑开关
（`legacyEditor`）已删除，Tiptap 是唯一的块编辑器；全文源码模式与守卫
（命中 §4.3 构造默认进源码）保留为唯一兜底。本文是实施依据之一，与
`docs/design/notion-block-editor-replication.md`（下称《复刻清单》，行为规格）
配套：复刻清单定「要什么」，本文定「用 Tiptap 怎么落、哪些落不了、代价是什么」。
下文 §2–§5 为原型验证与缺口盘点的历史记录，§6–§7 已按退役结果更新。

验证环境：2026-12-25，lab `/home/woz/Projects/mica`，
原型在 `experiments/tiptap-prototype/`（独立 package，未接入 `crates/mica-web`）。
全部 `@tiptap/*` 锁定 3.35.3（官方要求同版本），KaTeX 0.16.22，lowlight 3.3.0，
React 19.2.0。`npm test` 77 项全过（75 项 Markdown 往返 + 2 项 UI 包冒烟），
`npm run demo` 可看整篇笔记往返。

## 1. 结论先行

- **核心构造往返成立**。双链、图片嵌入宽度、Callout、高亮、Mermaid、公式、
  表格、任务列表在补 4 个自定义扩展后可逐字节往返（§3）。
- **官方 Notion-like 模板不能直接用**。它需要 Start 付费计划与 Pro License，
  且捆绑协作（Yjs）、AI 写作、mention、颜色等 Mica 已放弃的功能，组件代码
  经私有包分发。Mica 只用 MIT 的官方扩展包，UI 用既有 shadcn 组件自建（§2）。
- **最大代价是整篇重序列化**。Tiptap 的模型是 ProseMirror 文档，保存即整篇
  序列化为 Markdown，未编辑的段落也会被规范化（§4）。这与 ADR 0003
  「按字节跨度打补丁」冲突，必须按 ADR 0019 的取舍显式接受并设门禁，
  不能默默发生。
- **有三类内容会损坏**：frontmatter（喂进编辑器即毁，必须在编辑器外拆装）、
  脚注、`<details>`/任意原始 HTML。迁移前必须有预扫描守卫（§4.3、§5）。

## 2. 模板与包的取舍

官方模板（tiptap.dev/docs/ui-components/templates/notion-like-editor，
2026-12-25 核查）构成：StarterKit + emoji / mention / mathematics / unique-id /
placeholder / selection / typography / text-style / color / highlight /
text-align / subscript / superscript / task-list，外加协作与
`@tiptap-pro/extension-ai`，UI 组件（slash 菜单、drag-context-menu、
turn-into、table-node、toc-node、image-node-pro 等）由 CLI 复制进项目，
生产使用需 Start 计划。原型据此分三类：

### 2.1 已安装并验证（MIT 官方包）

| 包 | 用途 | 验证方式 |
| --- | --- | --- |
| `@tiptap/react` | `useEditor` / `EditorContent` / React NodeView | 导入冒烟 |
| `@tiptap/starter-kit` | 段落/标题/列表/引用/代码块/分隔线/粗斜删/行内代码/链接/撤销重做（内含 Link、Underline） | 往返 |
| `@tiptap/markdown` | Markdown ↔ JSON 双向（基于 marked，官方标注 Beta） | 往返 |
| `@tiptap/extension-table` | TableKit：表格节点、行列命令、对齐属性 | 往返 |
| `@tiptap/extension-task-list` + `extension-task-item` | 任务列表（嵌套） | 往返 |
| `@tiptap/extension-highlight` | `==高亮==`（自带 Markdown 分词与序列化） | 往返 |
| `@tiptap/extension-image` | Markdown 图片（alt 作图注、title） | 往返 |
| `@tiptap/extension-link` | 链接 mark（StarterKit 内含，原型改为显式扩展以修空格路径） | 往返 |
| `@tiptap/extension-placeholder` | 空块占位文案 | 导入 |
| `@tiptap/extension-mathematics` + `katex` | 行内/块公式节点，KaTeX 渲染（替代现 `formatMath` 伪渲染） | 往返 |
| `@tiptap/extension-drag-handle-react` | 块拖拽柄（⋮⋮） | 导入冒烟 |
| `@tiptap/extension-bubble-menu` | 选区浮动菜单容器 | 导入冒烟 |
| `@tiptap/extension-floating-menu` | 空行浮动菜单（`+` 入口） | 导入冒烟 |
| `@tiptap/suggestion` | 斜杠菜单 / 双链补全的触发与定位底座 | 导入冒烟 |
| `@tiptap/extension-file-handler` | 粘贴/拖入文件（图片上传） | 导入冒烟 |
| `@tiptap/extension-code-block-lowlight` + `lowlight` | 代码高亮（继承 codeBlock 的 Markdown 规格，已测） | 往返 |
| `@tiptap/extension-details` | 折叠块节点（无 Markdown 规格，见 §5） | 导入冒烟 |

### 2.2 模板有、Mica 不要（不装或禁用）

| 模板项 | 处置 | 理由 |
| --- | --- | --- |
| 协作 + caret（Yjs）、`@tiptap-pro/extension-ai` | 不装 | 单用户、无内置 AI（复刻清单 §4 已放弃） |
| mention | 不装 | @人/@日期已放弃；@笔记等价于双链补全 |
| color / text-style / text-align / node-background / node-alignment | 不装 | 颜色、对齐已放弃；装了也会诱使落盘无处安放的属性 |
| unique-id | 不装 | 块 UUID 与「放弃复制块链接」冲突；属性不进 Markdown，跨会话无意义 |
| typography | 不装 | 智能引号/破折号替换会改写原文，违背 Markdown 保真 |
| subscript / superscript | 不装 | 无 Markdown 语法；且 `~x~` 会被 GFM 解析成删除线（§4.3） |
| emoji 菜单 | 不装 | 封面/图标已有 emoji 选择器；正文 emoji 直接输入 Unicode |
| Underline（StarterKit 内含） | 禁用 | 下划线已放弃；代价是存量 `<u>` 被转义（§4.3，守卫覆盖） |
| image-node-pro / toc-node 等模板 UI | 不复制 | Pro License；等价 UI 自建（§5） |

## 3. Markdown 往返结果

方法：无头 `MarkdownManager`（与编辑器内 `editor.getMarkdown()` /
`contentType: 'markdown'` 同一引擎）做 parse → serialize，逐字节比对，
且二次往返必须稳定。75 项用例在 `experiments/tiptap-prototype/roundtrip.test.mjs`，
分 exact（逐字节）、normalized（钉死规范化结果）、lossy（钉死损坏结果）三档。

### 3.1 原装即往返（无需自定义）

- 高亮 `==hi **b**==`：Highlight 自带 tokenizer/serializer，嵌套粗体保真。
- 公式：`$x^2$` 行内、`$$…$$` 块级正是 Mica 口径（Mathematics 的 Markdown
  规格如此；但其**输入规则**是 Notion 口径 `$$…$$` 行内、`$$$…$$$` 块级，
  编辑器里必须替换，见 §5）。
- Mermaid：即 `language=mermaid` 的 codeBlock，围栏往返保真；渲染靠 NodeView。
- 任务列表：含嵌套、勾选状态；`[X]` 规范化为 `[x]`。
- 表格对齐 `:---` / `:-:` / `---:`、单元格内粗体/链接/行内代码/高亮/公式、
  `\|` 转义：保真（填充空格与前导空行属规范化，§4.1）。
- 图片 `![caption](Assets/a.png "title")`、相对 `.md` 链接、引用嵌套、
  有序列表起始编号、硬换行（行尾两空格）、空段落（连续空行保留为空段落节点）、
  `#tag`（纯文本原样往返，样式与点击靠 decoration，§5）。

### 3.2 自定义扩展后往返（原型已实现，`extensions.mjs`）

原装时这四类会被转义或损坏（`[[Note]]` → `\[\[Note\]\]` 等），原型用
`markdownTokenizer` + `parseMarkdown` + `renderMarkdown` 钩子补齐：

| 扩展 | 语法 | 模型 | 备注 |
| --- | --- | --- | --- |
| `WikiLink` | `[[x]]`、`[[x\|alias]]` | inline atom，attrs: target/alias（不做标题链接；含 `#` 的双链留在源码模式） | 表格内须写 `[[x\\|alias]]`（GFM 规则，原型已支持且渲染回 `\\|`） |
| `WikiEmbed` | `![[img.png\|400]]`、`![[img.png\|图注\|400]]`、`![[笔记]]`、`![[file.pdf]]` | inline atom，图片拆 caption/width，非图片保留 alias | 独占一段时即块级图片；缩放柄是 NodeView 事项 |
| `Callout` | `> [!NOTE] 标题` + 引用续行 | block 节点，attrs: kind（保留大小写）/title，content 为子块 | 多段、列表、代码、任务、嵌套引用、表格均可作 body；单行形式 `> [!NOTE] 正文` 靠 `inlineBody` 属性保真 |
| `MicaHardBreak` | 单元格内 `<br>` | 继承 HardBreak，补 `<br>` 分词 | 原装会转义成 `&lt;br&gt;`；补后单元格内逐字保真，表格外规范化为行尾两空格 |

另两个小修：`MicaInlineMath` 收紧分词（原装把 `$5 and $10` 吞成公式
「5 and」，原型要求定界符内侧非空格，价格文本恢复原样）；
`MicaLink` / `MicaImage` 对含空格路径渲染尖括号目标
`![a](<Assets/my img.png>)`（原装输出裸空格路径，二次往返即损坏）。

整篇混合构造（标题+双链+高亮+公式+Callout+任务+图片宽度+Mermaid+块公式）
逐字节往返，有专门用例。

### 3.3 已知不保真（钉死在测试里，迁移前必须处置）

见 §4。任何一项变差都会让原型测试变红，这是故意的。

## 4. 保真取舍（核心代价）

### 4.1 整篇规范化：保存即重写全篇

ProseMirror 文档没有「原文跨度」概念，`getMarkdown()` 序列化整篇。
实测规范化（语义不变、字节变化）：

- Setext 标题 → ATX；`*`/`+` 列表符 → `-`；`_em_`/`__bold__` → `*em*`/`**bold**`；
  `1)` → `1.`；`***` → `---`；标题尾随 `##` 删除；`~~~` 围栏 → ` ``` `；
  缩进代码块 → 围栏；单行 `$$x$$` 展开为三行；`<br>`（表格外）→ 行尾两空格。
- 表格整表重排：列宽填充对齐、表前多一个空行、无外侧竖线补齐。
- 松散列表变紧凑；任务与普通项混排的列表被拆成两个列表（中间加空行）。
- 引用式链接内联化 `[x][id]` → `[x](url)`；自动链接 `<url>` 与裸 `www.`
  展开为 `[url](url)`；`**[x](url)**` 规范化为 `[**x**](url)`。
- 围栏 info string 整体存为 language（`python title="x"` 原样往返，
  但语言选择/高亮需拆 `infoRest`，§5）。

影响：打开一篇外部工具写的笔记、改一个字、保存，git diff 可能波及全篇。
这与 ADR 0003 的字节级保真、以及「文件可被任何编辑器打开」的定位有张力。
可选缓解（ADR 0019 定口径，实施时三选一或组合）：

1. **接受规范化**：只在实际编辑后保存（打开不落盘），首次保存的 diff 由
   git 历史兜底。最简单，代价是 diff 噪声与外部工具格式被 Mica 风格覆盖。
2. **脏块回写**：维护 PM 节点 ↔ 原文块跨度映射，只重序列化改动过的块，
   未改块拼回原文。保真最好，但跨度映射随编辑漂移、块增删/拖拽/跨块选区
   都要维护，复杂度接近自研编辑器的一半。
3. **混合**：默认接受规范化；保存前若整篇 diff 超过阈值（行数占比），
   提示用户并可改走全文源码模式。

原型建议先做真实语料测量再定：拿用户 vault 全量笔记跑往返，统计逐字节
一致率与 diff 行数分布（§7 门禁 G2）。若一致率足够高，选 1；否则选 3。

### 4.2 Frontmatter 必须在编辑器外

把含 frontmatter 的全文喂给编辑器会毁文件（`---` 成分隔线、YAML 成二级
标题，实测钉死）。编辑器只吃 body：沿用现有 `stripFrontmatter` 思路，
但要升级为「拆出原文跨度 + 保存时原样拼回」，覆盖 YAML/TOML/JSON 三种，
与 ADR 0003 一致。封面/图标/标题等 frontmatter UI 保持在编辑器外。

### 4.3 会损坏的内容（守卫或自定义节点，二选一）

| 内容 | 实测损坏 | 处置方案 |
| --- | --- | --- |
| 脚注 `[^1]` | 变 `[^1](note)` 式伪链接，定义丢失 | 自定义 Footnote 节点（引用 atom + 定义块）或守卫拦截 |
| `<details>` 折叠块 | 标签被转义为 `&lt;details&gt;` 纯文本 | 复刻清单已定不做独立 Toggle 块；存量文件靠守卫拦截。Details 扩展无 Markdown 规格，装了也救不了往返 |
| 任意原始 HTML（`<span>`、注释等） | 转义为可见文本 | 守卫拦截；或做 RawHtml atom 原样保存（只读渲染、源码编辑） |
| `<u>` 下划线 | 禁用 Underline 后被转义 | 守卫拦截；或保留扩展仅作往返（菜单不提供），二选一 |
| `**[[Note]]**` 粗体双链 | atom 节点上的 mark 在解析时被丢弃，只剩 `[[Note]]` | 选区菜单对双链禁用行内格式防新增；存量靠守卫提示。根治需 mark 式双链或上游修复 |
| `H~2~O` 单波浪 | 被 GFM 解析为删除线 `H~~2~~O` | 守卫提示；Mica 本就不支持下标 |
| `![alt](a.png =400x)` | 不识别，转义成文本 | Mica 口径是 `![[img\|400]]`，不兼容此式；守卫提示 |
| 表格内双链别名竖线未转义 | 竖线切格，内容截断 | GFM 本义如此，Obsidian 同样要求 `\\|`；输入补全在表格内自动转义 |

**守卫**指：打开笔记时预扫描 body，命中上表构造则默认进全文源码模式
（或块编辑只读 + 顶部提示），用户显式切换才进 Tiptap 且知情。
这是迁移的硬门禁，不是可选项。

### 4.4 Beta 风险

`@tiptap/markdown` 官方标注 early release、API 可能变。应对：全部
`@tiptap/*` 精确锁定同版本；升级必须先跑原型往返套件（迁移后该套件
应随编辑器代码一起维护，扩充到真实语料样本）；自定义扩展只用公开钩子
（tokenizer/parse/render），不碰内部 API。

## 5. 缺口清单：模板没有、Mica 需要（对照复刻清单）

判定列：**官方**=官方包直接给；**自建 UI**=官方底座 + 用 shadcn 自写组件；
**自定义扩展**=要写节点/mark/插件；**守卫**=见 §4.3。

### 5.1 通用块机制（复刻清单 §3、§4）

| 功能 | 判定 | 扩展方案 |
| --- | --- | --- |
| `+` 加块按钮 | 自建 UI | FloatingMenu 或自写 hover 浮层（绝对定位，不占布局）；Alt+点击加在上方自写命令 |
| `⋮⋮` 拖拽排序 | 官方 | DragHandle（react 版）；落点线样式自调；移动端长按拖需自测 |
| 点击柄/右键开块菜单 | 自建 UI | 劫持 contextmenu + 长按；菜单用 shadcn DropdownMenu/ContextMenu；与柄共用一份菜单定义 |
| Esc 选块、方向键移选、Shift 扩选、Delete/Cmd+D | 自定义扩展 | PM 插件维护块选区状态（NodeSelection 扩展）；`@tiptap/extension-node-range` 可作底座评估 |
| Cmd+A 逐级全选 | 自定义扩展 | keymap 三段式（块内→整块→全篇） |
| Alt+拖拽复制块、Cmd+Shift+↑/↓ 移动块（含嵌套进出） | 自定义扩展 | 命令层操作节点跨度；嵌套进出需列表层级变换 |
| 斜杠菜单 | 自建 UI | Suggestion 底座 + 自写菜单；条目沿用现 `slash.ts` 清单（h1–h3/段落/引用/分隔线/列表/待办/表格/代码/双链/附件/标签/Mermaid/公式/Callout）+ 动作类命令；中英双语 |
| Markdown 快捷输入 | 官方 | StarterKit/TaskItem/Highlight 输入规则；`>` 保持引用（不跟 Notion Toggle）；`mdShortcuts` 偏好关时禁用 input rules |
| 粘贴 Markdown 成块 | 自定义扩展 | handlePaste 插件：纯文本疑似 Markdown 时 `editor.markdown.parse` 后插入；富文本转 Markdown 提示有损 |
| 粘贴 TSV 成表 | 自定义扩展 | handlePaste 识别制表符文本，构造 table 节点 |
| 撤销/重做 | 官方 | StarterKit history；与自动保存的脏标记/合并窗口对齐自写 |
| 转换为（Turn into） | 自建 UI | 命令组合（setNode/toggleList 等）；转结构块只许空块/单行发起（复刻清单 §4） |
| 转换为页面 / 移动到 | 自建 UI | 调 core 既有写路径建笔记/跨文件移动，编辑器内以 wikilink 替换 |
| 复制块为 Markdown | 自定义扩展 | 单节点序列化（MarkdownManager 渲染子集）写剪贴板 |
| 源码编辑（单块） | 自定义扩展 | 节点 ↔ Markdown 片段互转：序列化单节点进等宽编辑浮层，确认后 parse 回节点替换；尺寸与渲染态对齐（硬约束） |
| 全文源码模式 | 已有 | EditorView 内全文 textarea 保留为兜底与守卫落点（单块 SourceEditor 已退役） |

### 5.2 选区浮动菜单（复刻清单 §5）

| 功能 | 判定 | 扩展方案 |
| --- | --- | --- |
| 菜单容器与定位 | 官方 | BubbleMenu；表格单元格内定位避开行列柄需自调 |
| 粗/斜/删/行内代码/链接/高亮/清除格式 | 官方 | StarterKit + Highlight 命令；Cmd+K 链接弹窗自建（shadcn Popover），含双链补全 |
| 适用范围（§5.1 表） | 自定义扩展 | BubbleMenu `shouldShow` 按选区所在节点判定：代码/公式/源码态/跨块不弹；行内代码内精简菜单 |
| 行内公式入口 | 自建 UI | 插入/编辑 inlineMath 节点（TeX 输入弹窗 + KaTeX 预览） |
| 移动端键盘上方工具条 | 自建 UI | 自写工具条复用同一命令集；选区菜单并入 |

### 5.3 简单块与列表（复刻清单 §6、§7）

| 功能 | 判定 | 扩展方案 |
| --- | --- | --- |
| 段落/标题/引用/分隔线 | 官方 | StarterKit；标题只给 H1–H3 入口，H4–H6 存量可渲染 |
| Toggle 标题/列表折叠（视图状态） | 自定义扩展 | decoration 插件按标题/列表项隐藏其下范围，状态存 localStorage（笔记+标题）；不用 Details 节点（无 Markdown 落点） |
| 目录块 `[[toc]]` | 自定义扩展 | WikiLink 特殊 target 或独立 atom + 大纲渲染；优先级低（右栏大纲已有） |
| 列表回车/退级/Tab 嵌套 | 官方 | StarterKit list keymap + TaskItem nested；缩进 2 空格与现解析一致（MarkdownManager indentation 已设 2） |
| 加项/删项按钮、上移/下移项 | 自建 UI | hover 浮层 + 命令；删含子项可撤销兜底 |
| 待办勾选、Cmd+Enter | 官方+自建 | TaskItem 复选框；快捷键自加 |
| 有序列表起始编号 | 官方 | orderedList start 属性往返保真（已测）；字母/罗马样式放弃 |

### 5.4 表格（复刻清单 §8）

| 功能 | 判定 | 扩展方案 |
| --- | --- | --- |
| 单元格所见即所得、行内格式 | 官方 | TableKit 单元格即段落；`\|` 转义、`<br>` 换行已验证 |
| 右侧加列条/下侧加行条、右下角拖拽增删 | 自建 UI | 绝对定位浮层 + addColumnAfter/addRowAfter 等命令；拖拽预览自写 |
| 行/列柄菜单（插/复制/清空/删除/对齐） | 自建 UI | 柄浮层 + 命令组合；对齐写 align 属性（往返已测） |
| 拖拽行列重排 | 自定义扩展 | 官方无此命令，自写行列移动事务 |
| Tab 跳格、末格加行 | 官方 | TableKit 内置 |
| 列宽拖拽 | 禁用 | `resizable: false`，否则 width 属性无 Markdown 落点、保存即丢 |
| 合并单元格/表头列/颜色/转数据库 | 放弃 | 与复刻清单一致；TableKit 的 mergeCells 命令不暴露 |

### 5.5 代码与 Mermaid（复刻清单 §9）

| 功能 | 判定 | 扩展方案 |
| --- | --- | --- |
| 语言选择（搜索） | 自建 UI | NodeView 浮层 + 语言清单沿用现 `CODE_LANGUAGES`；`infoRest` 需给 codeBlock 加属性保真（现整体塞 language） |
| 复制按钮、换行开关 | 自建 UI | NodeView 浮层；wrap 存 localStorage |
| 代码编辑（Tab 缩进等） | 官方 | codeBlock 本体即等宽编辑；括号闭合可选自加 |
| 语法高亮 | 官方 | CodeBlockLowlight；语言集按清单裁剪控体积 |
| Caption（块下斜体行） | 自建 UI | NodeView 识别紧随的斜体段落作图注编辑，落盘仍是普通段落 |
| Mermaid 预览/源码切换 | 自定义扩展 | codeBlock NodeView 按 language=mermaid 分流，复用现 mermaid 渲染与错误态；编辑时分屏或切换，尺寸稳定 |

### 5.6 图片与媒体（复刻清单 §10）

| 功能 | 判定 | 扩展方案 |
| --- | --- | --- |
| 插入（上传/粘贴/拖入/链接） | 官方+自建 | FileHandler 底座；上传走既有附件 API 落 `Assets/`，插入 `![[附件]]` 或 `![alt](…)` 与现规则一致 |
| 拖拽改宽 | 自定义扩展 | WikiEmbed NodeView 两侧柄，写 width 属性（`\|400` 往返已测）；远程图片无宽度落点（现规则一致） |
| 图注（alt） | 自建 UI | NodeView 图注编辑，写 caption/alt |
| 替换/下载/全屏 | 自建 UI | 复用现 Lens 预览；替换保留 caption/width |
| 视频/音频/PDF 嵌入 | 自定义扩展 | WikiEmbed NodeView 按扩展名分流预览，落盘仍是 `![[file]]` |
| 链接卡片 | 自定义扩展 | 独占一段的外部链接以 decoration/NodeView 渲染卡片（标题/域名），落盘普通链接；不嵌 iframe |
| 文件块 | 自建 UI | 附件链接渲染为文件卡片（同上分流） |
| src 路径映射 | 自定义扩展 | 文件内是相对路径，编辑器需 `/api/asset/…`；NodeView 渲染时映射，attrs 保持原文路径，禁止把 API 路径写回文件 |

### 5.7 Callout / 公式 / 双链 / 标签（复刻清单 §11 及 Mica 特有）

| 功能 | 判定 | 扩展方案 |
| --- | --- | --- |
| Callout 类型切换、图标 | 自建 UI | 原型 Callout 节点 + NodeView：图标点击出类型菜单（沿用现 CALLOUT_TYPES/样式），title 行内编辑（原型 title 为原始字符串，格式化标题需升级为行内 content） |
| 公式编辑 | 自建 UI | Mathematics 节点 + 点击弹窗（TeX + KaTeX 预览）；**输入规则替换**为 `$…$` 行内、`$$…$$` 块级（官方是 `$$`/`$$$`） |
| 双链补全 | 自建 UI | Suggestion 以 `[[` 触发，候选来自 core 索引（stem/标题匹配）；`wikiComplete` 偏好可关 |
| 双链点击跳转、未解析样式、悬停预览 | 自建 UI | WikiLink NodeView/decoration；解析状态由索引注入 |
| 双链改名联动 | 已有 | core 既有 rename 逻辑不变；编辑器内改 target 走同一 API |
| `#tag` 样式/点击/补全 | 自定义扩展 | decoration 插件扫文本节点（避开代码/标题），点击进标签页；补全走 Suggestion 以 `#` 触发；落盘纯文本 |
| 笔记嵌入预览 `![[笔记]]` | 自定义扩展 | WikiEmbed NodeView 拉取目标笔记渲染只读预览（防递归嵌套） |

### 5.8 页面级与移动端（复刻清单 §12、§13）

| 功能 | 判定 | 扩展方案 |
| --- | --- | --- |
| 封面/图标/全宽小字号 | 已有 | frontmatter + localStorage 偏好，编辑器外 |
| 长按块菜单/拖拽、点选操作条 | 自建 UI | 长按手势层复用右键菜单；操作条复用块命令集 |
| 表格移动端行列操作 | 自建 UI | 选中表格常显加行/加列与柄（无 hover） |
| 尺寸稳定（编辑/阅读同尺寸） | 自定义扩展 | 全部工具绝对定位浮层；阅读模式建议同 schema 只读编辑器（editable:false）保证同尺寸，替代现 markdown.tsx 渲染路径前需比对链接/标签/Callout 交互与长文性能 |
| 中文输入法 | 自测 | PM 对 IME composition 有专门处理，但斜杠/双链补全触发需在中文输入下实测 |
| 外部文件变更冲突 | 自建 UI | watcher 发现磁盘变更时，若编辑器脏则提示重载/保留，禁止静默覆盖 |
| 偏好接入 | 自建 UI | 字体/行高/页宽/spellcheck 走 CSS 变量；mdShortcuts/wikiComplete 开关控制插件启停 |
| 体积 | 自测 | Tiptap+PM+KaTeX+lowlight 进单二进制内嵌资源；编辑器 chunk 懒加载，lowlight 语言裁剪，构建后量 gzip 增量 |

## 6. 与现有实现的关系

- 现编辑器（EditorView 4742 行 + SimpleBlockEditor/TableBlockEditor/BlockTools
  等）是「原文片段变换」模型，保真靠不重写未改块；Tiptap 是「文档模型 +
  整篇序列化」。切换等于换掉编辑核心，复刻清单的行为规格不变，实现路径全换。
- 可复用：slash 条目定义、Callout 类型/样式、语言清单、附件 API、core 索引
  与写事务、封面/大纲/右栏等页面级组件；全文源码模式是 EditorView 内的
  textarea（符号条与双链/标签补全保留），不再有单块 SourceEditor。
- 已退役（2026-12-25）：SimpleBlockEditor / BlockTools / TableBlockEditor /
  SlashMenu / SourceEditor / block-editor/BlockShell / ExtensionBlocks
  （CALLOUT_STYLES 迁入 `lib/blockTools.ts`，MermaidBlock 迁入
  `components/tiptap/elements/code-block/extension.tsx`）、`lib/blocks.ts` / `lib/blockOps.ts` /
  `lib/table.ts` / `lib/math.ts`、`lib/slash.ts` 的 slashSkeleton、
  `lib/markdown.tsx` 的行内渲染（只剩 `stripFrontmatter`，改 `.ts`），以及
  `unified` / `remark-parse` 依赖。旧撤销栈只服务全文源码模式的离散插入，
  不再拦截 Tiptap（`.tiptap-doc`）的撤销/重做。

## 7. 切换门禁（历史记录：双跑期门禁，旧编辑器已于 2026-12-25 删除）

- **G1 往返套件**：原型 75 项用例迁入编辑器代码并保持全绿；新增构造先加用例。
- **G2 真实语料测量**：用户 vault 全量笔记（只读）跑往返，报告逐字节一致率、
  diff 分布、命中 §4.3 守卫的篇数；据此定 §4.1 缓解方案。
- **G3 守卫上线**：frontmatter 拆装 + 损坏构造预扫描 + 源码模式落点，先于
  任何 Tiptap 编辑入口。
- **G4 行为对齐**：复刻清单 §3–§13 逐项验收，含 §5.1 选区菜单适用范围、
  尺寸稳定逐块比对、移动端长按与工具条。
- **G5 中文输入与长文**：IME 下斜杠/补全/快捷输入实测；长笔记打开/输入延迟
  与现编辑器对比。
- **G6 体积与构建**：单二进制增量可接受；`./scripts/check` 与前端 build 全绿。

分期建议：先 G2/G3（保真地基），再核心编辑（段落/列表/表格/代码/图片/
Callout/公式/双链）双跑，最后块菜单/选区菜单/移动端与退役旧路径。
每期一个问题一个任务、详细 brief、逐个 review（既有工作方式）。

参考：Tiptap 官方文档 Notion-like 模板页、Markdown 扩展（Beta）与自定义
扩展集成指南、Mathematics 扩展页，2026-12-25 核查；包版本与行为以原型
实测为准。
