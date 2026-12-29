# Mica 接口对齐审计（设计稿 / gap plan vs 当前代码）

> **现行口径（2026-12-27 更新）**：本文是历史审计快照，多处已被 ADR 0017–0020 与后续实现取代，不再代表现状：Web 面板已完整实现（`App.tsx` 不存在，现为 `src/app/layout.tsx` + TanStack Router 文件路由，ADR 0020）；图谱页现行口径为**默认全局图谱、全部深度、无深度控件**，局部图谱只在编辑页右面板（固定深度 1），下文「默认局部、深度 1–3 可调 / 全局即将推出」已过期；「即将推出」标注的收藏、模板、全局图谱、收件箱归档等均已落地，界面不再保留该标注；配置与目录口径见 ADR 0012（`.mica/config.toml`、`.mica/templates/`、`Inbox/`、`Assets/`）。

> 审计范围：`docs/design/ui-design.html`（含「规格与 MVP 切线」）、`docs/design/mica-core-cli-gap-plan.md`、`docs/design/mica-template-spec.md`、`docs/design/mica-index-design.md`。
> 代码基线：当前工作树（第 7 批修复完成，`HEAD 11fb295`）。gap plan 写于 `7618dc3`，其中回收站、附件、设置、索引状态、标签批量、收件箱、未链接提及、版本历史、cover/icon、文件操作、授权、CLI 远程、模板等大量条目已在后续批次落地，本文以当前代码为准重新核对。
> 本次只做审计，不改功能代码。

## 0. 总览

- **core / CLI / API 已基本追上设计稿**：前七批已实现软删除回收站、附件上传/删除/孤儿检测/安全文件服务、配置读写与差异写盘、索引状态、标签全库操作、收件箱、未链接提及、Git 版本历史与自动提交/推送、cover/icon、目录/移动/改链、模板核心能力、单用户授权、CLI 远程模式、`#标签` 搜索与诊断降级等。
- **最大缺口在 Web 面板本身**：`crates/mica-web/src/App.tsx` 目前只有 289 行，是「侧栏搜索/标签/笔记列表 + 只读正文/反链 + 重建索引按钮」的最小面板；设计稿中的登录页、主页、文件树、编辑器、命令面板、搜索页、图谱、收件箱、标签管理、附件管理、回收站、库健康、设置、模板管理、版本历史、移动端布局、i18n/主题/快捷键等均未实现。
- **其次是 CLI/API 一一对应缺口**：history、mentions、config、inbox 列表/转正、attachments 上传/删除/孤儿清理、trash 单条彻底删除、tasks 列表等有 API 或 core 能力但无 CLI；部分设计稿字段（如模板说明/使用次数、附件类型/时间、标签最近使用/家族汇总）core 尚未建模。
- **设计稿标注「即将推出」的项**多数仍为规划态；其中 cover/icon、模板、全局图谱已有部分后端能力，但 UI 仍未开放或仍按设计稿标注为即将推出，需要统一口径。

---

## 1. 重点核对清单

| 项 | 设计稿要求 | 现状 | 缺口 | 建议批次 |
|---|---|---|---|---|
| 回收站 | 软删除；列表显示标题/路径/删除时间；恢复、单条彻底删除、清空；彻底删除/清空两段确认；不自动清理、无 retention；入口在头像菜单与设置，带计数 | core：`trash_note`/`restore_trash_entry`/`purge_trash_entry`/`empty_trash`，含 meta/内容先移后写、路径校验、诊断降级。API：`GET /api/trash`、`POST /api/trash/{id}/restore`、`DELETE /api/trash/{id}`、`POST /api/trash/empty`。CLI：`mica trash list/restore/empty`。Web：无 | CLI 缺 `trash purge/delete <id>`；Web 缺回收站页、两段确认与头像菜单计数；API list 只有数组（诊断仅 stderr），无批量/计数辅助字段 | A-1（CLI 补齐）、C-1（Web 回收站） |
| 附件管理 | 列表字段：文件名、类型、大小、目录、引用笔记、孤儿；汇总全部/被引用/孤儿/缺失引用；类型/孤儿筛选与搜索；多选上传、原文件名+重名后缀；删除孤儿/被引用需确认并列出引用；一键清理孤儿两段确认；`/api/asset` 安全服务；图片 Lens/预览 | core：`save_attachment`、`list_attachments`、`list_orphan_attachments`、`delete_attachment`、`read_asset_bytes`（限定 `attachments.directory`）。API：`GET/POST /api/attachments`、`DELETE /api/attachments/{*path}`、`GET /api/asset/{*path}`（CSP sandbox + nosniff）；单文件 multipart 解析。CLI：`mica attachments list/orphans`。Web：无 | 无批量孤儿清理 API/CLI（设计是一键清理全部孤儿）；multipart 只取第一个文件，未支持设计的多选一次上传；CLI 缺 upload/delete；附件信息缺类型/所在目录/添加时间等设计字段；Web 缺附件管理页、筛选、Lens 预览、上传与确认删除；`attachments.paste_image` 配置未实现 | A-2（API/CLI 补齐）、B-2（配置）、C-2（Web 附件页） |
| Settings 读写 | 内核配置走草稿+保存，只写与默认不同的项；保存条只显示未保存项数；环境变量/命令行覆盖项置灰只读并标注真实来源；凭据区可输入并复制 env 配置、不回显已注入密码/Token；UI 偏好（主题/字体/字号/时区/快捷键/语言）只存本机、即时生效、不进 `.mica/config.toml`；配置项含 `search.aliases`、`search.tags`、`attachments.directory`、`attachments.paste_image`、`history.remote`、`history.auto_push` | core/API：`GET /api/config` 返回 `frontmatter_format`、`ignore`、`search.tokenizer`、`naming.template`、`attachments.directory`、`.mica/templates/`（固定）、`history.remote`、`history.auto_push` 的 value/source/env_var；`PUT /api/config` 拒绝 env/cli 覆盖冲突（409），差异项写入 `.mica/config.toml` 且原子写。CLI：无 config 命令。Web：无设置页，无本机偏好存储 | 配置模型缺 `search.aliases`、`search.tags`、`attachments.paste_image`（搜索范围/粘贴图片开关无后端）；无 `history` 保留/版本历史相关 UI 偏好接口；Web 无草稿/保存条/来源置灰/凭据 env 复制区/语言/主题/字体/字号/时区/快捷键设置；CLI 缺 `config get/set`；设计稿凭据 env 名为 `MICA_USERNAME`/`MICA_NICKNAME`/`MICA_PASSWORD`，代码实际为 `MICA_AUTH_USERNAME`/`MICA_AUTH_NICKNAME`/`MICA_AUTH_PASSWORD`（需定版或兼容别名） | A-3（CLI config）、B-1（配置 schema/env 定版）、B-2（UI 偏好存储）、C-3（Web 设置页） |
| 索引状态 | 侧栏索引卡显示笔记数、最后重建时间、耗时、是否重建中、是否待重建；重建中 Border Beam/进度；watcher 溢出/异常显示横幅提示手动「重建索引」；不设定时重建 | core：`VaultIndex` 状态/诊断、`LiveVault` 后台原子重建；`--reindex-interval` 默认 0；watcher 溢出/失败置 `needs_rebuild`，不自动重建。API：`GET /api/index` 返回 note_count/last_rebuilt_at/last_rebuild_duration_ms/rebuilding/needs_rebuild + 可选 diagnostics；`POST /api/reindex`。CLI：`index`、`reindex`（本地/远程）。Web：仅 Reindex 按钮，无状态卡/横幅 | Web 未消费 `/api/index` 状态、无待重建/诊断横幅、无进度/描边动效；`index` CLI 本地只打印 SyncReport，远程 `index` 输出状态格式与本地不同（非 JSON 时字段不同）；缺少前端自动刷新/重建中状态轮询 | C-4（Web 索引卡与横幅）、A-4（CLI index 输出对齐） |
| 标签批量与家族 | 标签管理页：汇总总数/篇次/嵌套/待整理；搜索/筛选/排序（用量/名称/最近使用/按家族）；家族成块、父子缩进连接线、虚拟父级；行内重命名/合并/删除（冲突转合并、删除只摘标签）；批量整理（勾选、批量合并/删除、两段确认）；标签云完整名字、篇数四档、默认前 6 展开；`#` 搜索模式 | core/API/CLI：标签计数 `list_tags`、全库 rename/merge/delete（dry-run/原子写/保留格式）、`#` 开头搜索模式、`mica tags rename/merge/delete`；API `GET /api/tags`、`POST /api/tags/rename|merge`、`DELETE /api/tags/{*tag}`。Web：侧栏仅有简单计数胶囊筛选，无标签管理页/批量 | `GET /api/tags` 仅 `tag -> count`，缺最近使用时间、含子标签汇总、父子层级/家族结构；core 未提供批量多标签删除/批量操作 API（merge 支持多源，delete/rename 单标签）；Web 缺标签管理页、排序/筛选/批量、标签云四档与折叠、`#` 模式提示与标签建议；CLI 缺 `tags list --json` 之外的家族/最近使用数据 | A-5（标签元数据/批量 API）、C-5（Web 标签管理页） |
| Inbox 收件箱 | 快速捕获进 `inbox/YYYY-MM-DD-HHmm.md`（撞名 -2）；按日期分组；卡片显示正文/来源/时间；可编辑、删除、转为笔记（保留时间戳文件名并登记别名）；归档/清空动效标即将推出；主导航/手机底栏入口与计数 | core：`capture_inbox_note`、`list_inbox_groups`、`promote_inbox_note`（移出 inbox、登记时间戳别名、改链、事务）。API：`POST/GET /api/inbox`、`POST /api/inbox/{id}/promote`。CLI：仅 `mica capture`。Web：无 | CLI 缺 `inbox list/promote`（以及删除收件箱项）；API `InboxItem` 无正文摘要/来源字段（捕获来源未存储）；Web 无收件箱页、快速捕获入口、日期分组、转正/删除/归档；归档本身设计标即将推出，未实现 | A-6（CLI inbox + 字段）、C-6（Web 收件箱） |
| 未链接提及 | 笔记正文/右栏按标题+别名检测未链接提及，排除已有双链/代码；可一键转双链；与反链分组展示；设计稿标「即将推出」 | core：`find_unlinked_mentions`、`link_mention`（标题/别名、边界、安全范围、span 校验）。API：`GET /api/mentions/{*path}`、`POST /api/mentions/link/{*path}`。CLI：无。Web：无 | 无 CLI 命令；Web 无提及列表/一键转双链/反链分组；API 路径与 gap plan 写的 `/api/note/<path>/mentions`、`/link-mention` 不一致（实际为 `/api/mentions/...`，需统一契约或更新文档） | A-7（CLI mentions + 路径定版）、C-7（Web 提及 UI） |
| 版本历史 | 笔记更多菜单/命令面板/设置入口；列表含提交说明/时间/作者/短 hash/增删行数（自动提交作者 mica）；只读旧版本预览；恢复两段确认并提示未提交修改会被覆盖；非 Git 显示未开启+手动开启按钮；自动提交在 core 写后钩子、静默 5 分钟（Web/CLI/Agent 共用）、消息 `mica: ... N files changed`、merge/rebase 跳过；附件不进 Git、只跟踪 Markdown/模板/.mica/config.toml；可选 `history.remote`/`history.auto_push`，push 失败不阻塞并提示重试 | core：`history_status`（含 warnings）、`init_history`（半成品恢复）、`note_history`、`read_note_revision`、`restore_note_revision`（恢复前自动提交未提交修改并返回 `pre_restore_commit`）、`auto_commit_vault`（限定 Markdown/.mica/templates/.mica/config.toml、敏感文件警告、自动 push）。API：`GET /api/history/status`、`POST /api/history/init`、`GET /api/history/note/{*path}`、`GET /api/history/rev/{rev}/{*path}`、`POST /api/history/restore/{rev}/{*path}`。Web：无 | CLI 完全缺 `history` 命令（status/log/show/restore/init）；API 路径与 gap plan 的 `/api/note/<path>/history` 不一致；`note_history` 未使用 `git log --follow`（重命名后历史可能断）；UI 缺历史列表/预览/恢复两段确认/未开启状态/自动提交与推送状态；自动提交消息时间格式与设计示例（空格格式）略有差异；Web 无 `history.remote/auto_push` 设置行 | A-8（CLI history + follow + 路径定版）、C-8（Web 版本历史） |
| cover/icon | `cover` 为附件相对路径或 URL，`icon` 为 emoji/短文本或附件路径；一等字段解析/API/PATCH/展示；笔记页可更换/移除/调整封面、页面图标选择器；文件夹图标共用选择器并恢复默认；设计稿目前仍把封面/图标标为「即将推出」 | core：`validate_cover`/`validate_icon`、解析、创建/PATCH、模板渲染校验、cover 相对路径纳入 assets/audit/附件保护、rename/move 改相对 cover；API：摘要/详情/PATCH 含 cover/icon；CLI：`new --cover/--icon`、`edit --set-cover/--set-icon`。Web：无 | Web 无封面/图标展示与编辑、无 emoji 选择器、无文件夹图标（core 也未建模文件夹图标）；设计稿 UI 仍标「即将推出」与代码现状不一致，需要更新设计稿/发布口径；封面调整位置（coverOff/position）无字段/API | B-3（设计口径/字段补全）、C-9（Web cover/icon） |
| 文件操作（建目录/移动/目录图标） | 文件树新建笔记/子目录（先笔记后目录，内联命名）；目录重命名（子路径跟随、改链）、移动目录（禁止移入自身/子目录、撞名处理）、删除空目录；笔记重命名只改 frontmatter `title`，文件名不变；移动只换目录、保留原文件名（撞名加后缀）；目录菜单含重命名/更换图标/移动/删除；树显示目录图标 | core/API/CLI：`create_folder`、`move_entry`/`move_folder`（改链、事务、dry-run）、`rename_note`（改文件名+改链）；API `POST /api/folders`、`GET /api/folders`、`POST /api/move`、`POST /api/rename`；CLI `folder create/list`、`mv`、`rename`。Web：无文件树/操作 | **语义冲突**：当前 rename API/CLI 是改文件路径+改链，设计稿要求「重命名只改标题、文件名永不变」；当前 move 遇目标已存在返回 409 冲突，设计稿要求撞名加后缀；无删除目录 API/CLI；无文件夹图标字段/API/UI；无内联命名/文件树 UI；目录移动/重命名的冲突策略与设计稿不一致，需要定版 | B-4（文件操作语义定版）、A-9（删目录/撞名策略）、C-10（Web 文件树） |
| 模板管理 | 模板是普通 Markdown；模板固定在 `.mica/templates/`（不可配）、不进索引/图谱/审计/文件树；变量替换（时间/笔记/交互/格式/偏移/未知保留/cursor/clipboard）；`title_format`；frontmatter 合并；管理页样张画廊、搜索、用此新建、复制/删除（两段确认）、新建模板；独立编辑页（标题格式/标签/正文/变量补全/右栏校样/草稿）；新建入口先选模板；笔记菜单「存为模板」；CLI/API 一一对应；设计稿多处标「即将推出」（规格页列 MVP 后） | core/API/CLI：模板列表/读取/保存/删除入回收站、渲染变量/时间/偏移/时区/locale/cursor UTF-16/frontmatter 展开/坏 frontmatter 诊断/路径校验/大小上限/符号链接拒绝；`mica template list/show/save/delete`、`mica new --template`；API `GET/POST /api/templates`、`GET/DELETE /api/templates/{*name}`、`POST /api/notes` 支持 template/clipboard/cursor_offset。Web：无 | 缺模板「新建空白/编辑/复制」API/CLI（当前只能从笔记 save）；`TemplateInfo` 缺说明、使用次数、更新时间等设计字段；`mica create --template <name> [--title <t>]` 与当前 CLI（`mica new [TITLE] --template`，无 `--title` 选项）不完全一致；Web 缺模板画廊/编辑页/变量补全/校样/新建选模板弹窗；设计稿仍标「即将推出」与已实现的后端不一致 | A-10（模板 CRUD/字段/CLI 对齐）、C-11（Web 模板管理）、B-3（设计口径） |
| CLI/API 一一对应 | 每个能力一个 core 函数，CLI 与 API 两个薄壳共用参数与 JSON 输出；远程 `--server`/`MICA_SERVER` + `MICA_API_TOKEN`；远程不静默忽略本地 DIR；无对应 API 的明确报错 | 已对齐：new/edit/rename/mv/folder/audit/tags/search/backlinks/graph/trash(list/restore/empty)/attachments(list/orphans)/capture/template(list/show/save/delete)/index/reindex；远程通用转发、DIR 冲突报错、多 tag 搜索、new JSON 同形。未对齐：history（仅 API）、mentions（仅 API）、config（仅 API）、inbox list/promote（仅 API）、attachments upload/delete（仅 API）、trash purge（仅 API）、tasks（仅 core `list_tasks`，无 API/CLI）、parse 仅本地且明确报错 | 缺 CLI：`history`、`mentions`、`config`、`inbox list/promote`、`attachments upload/delete`、`trash purge`；缺 API/CLI：全库待办视图（设计标 MVP 后）；`GET /api/search` 多 tag 与 CLI 已对齐；API 路径/字段与 gap plan 文档有多处命名差异（history、mentions、templates 等）需统一文档或兼容别名 | A-11（补齐剩余 CLI/API 对应）、A-12（API 契约文档同步） |
| 授权（登录/昵称/token） | 单用户：用户名+昵称+密码登录；登录页/登出/侧栏头像昵称行；昵称用于界面问候；API Token 单个，客户端/服务端同用 `MICA_API_TOKEN`；凭据只走 env/CLI、不落 `.mica/config.toml`；serve 绑非本机强制 token；设置页可生成/复制 env 配置，不回显已注入密码/token | core/API：Bearer token（大小写不敏感）、`/api/auth/login` 会话 Cookie（CSPRNG、7 天、上限 32、HttpOnly/SameSite/Secure）、`/api/auth/logout`、`/api/auth/me`（未授权不返回用户名/昵称）、登录限速、Host/Origin 校验、旧 `.mica/auth.toml` 警告不读、Debug 脱敏。CLI：远程强制 `MICA_API_TOKEN`。Web：无 | 设计 env 名 `MICA_USERNAME`/`MICA_NICKNAME`/`MICA_PASSWORD` 与代码 `MICA_AUTH_*` 不一致；Web 无登录页/登出/用户行/昵称展示/401 处理；无「复制 env 配置」设置区；gap plan 中「用户名/昵称可进 `.mica/config.toml`」与 UI 规格「凭据只走 env/CLI、不落盘」矛盾，代码按后者（CLI/env）实现，需要文档统一；无 CLI auth 登录（单用户 token 模式可接受，但需写明） | B-5（env 命名/文档定版）、C-12（Web 登录/用户行/授权设置） |
| 图谱（局部/全局） | 默认局部图谱，以当前笔记为中心、深度 1–3 可调；全局图谱（全部深度、无深度调节）设计稿标「即将推出」；节点大小按度数、hover 高亮邻居、点击跳笔记、拖拽/缩放/平移、重新布局、减动效；标签节点点击进 `#标签` 搜索 | core/API/CLI：`export_graph` 支持 center/depth/include_unresolved；API `GET /api/graph`；CLI `mica graph --center/--depth/--include-unresolved`。Web：无 | Web 无图谱视图/力导向渲染/局部全局切换/深度滑杆/重新布局/标签节点；全局图谱后端已支持（不传 center），但设计仍标即将推出；图谱物理/WebGL 未实现 | C-13（Web 图谱）、D-1（全局图谱 UI/口径） |
| 搜索（#标签模式） | 无 `#` 为全文搜索；`#` 开头进入标签搜索模式，只匹配标签，先列匹配标签（带篇数）再列笔记，有模式提示；点任意标签统一以 `#标签` 打开搜索；多 tag 过滤；标签参与搜索/别名参与搜索可配置 | core/API/CLI：BM25 + fuzzy + `is_tag_query`/`search_by_tag`；API `GET /api/search` 支持 `#` 与重复 `tag`/`tags` 多过滤；CLI `search` 支持 `--tag` 多值与 `#` 模式；Web：侧栏标签按钮设置 `tag` 过滤、搜索框直接调用 `/api/search?q=...`，无 `#` 模式提示/标签建议/命令面板 | Web 无搜索页/命令面板/标签建议/模式提示/结果高亮；`search.aliases`/`search.tags` 配置与行为开关缺失（当前搜索是否包含别名/标签固定，无 API 开关）；设计稿点标签统一打开 `#` 搜索浮层未实现 | B-1（搜索开关）、C-14（Web 搜索/命令面板） |
| 库健康（audit 修复动作） | 集中列出死链/孤儿/缺失附件/解析错误；入口头像菜单（警示徽标计数）、设置、主页卡片、命令面板；点开笔记处理；「移除死链/移除引用/标记已处理」等一键修复标「即将推出」（无 core 写接口，MVP 内只读） | core/API/CLI：`audit_vault` 返回 summary/broken_links/ambiguous_links/orphan_notes/isolated_notes/missing_assets/parse_diagnostics/file_diagnostics；API `GET /api/audit`；CLI `mica audit`。Web：无 | 无任何修复写接口/CLI/API（设计标即将推出）；Web 无库健康页/徽标计数/打开笔记定位/筛选分组；`AuditSummary` 无待处理计数聚合供头像徽标直接消费（可由前端计算） | C-15（Web 库健康只读）、D-2（一键修复，设计标即将推出） |
| 收藏 | 侧栏收藏区、笔记收藏/取消、`fav` 状态；设计稿标「即将推出」（存储方式未定） | 无 core/API/CLI/Web 实现 | 完全未实现；需先定存储方式（frontmatter `favorite` vs 本机偏好/本地文件）再设计接口 | D-3（定存储后实现，设计标即将推出） |
| 快捷键/语言/主题/UI 偏好 | 本机偏好：主题（light/dark/system）、界面语言（默认 English，可切中文，文案/日期随语言，笔记内容不翻译）、字体/字号/行高/页宽、时区显示、日期格式、快捷键全量可改绑/冲突检测/恢复默认、新建位置、捕获后打开、紧凑侧栏、spellcheck/wiki 补全/Markdown 快捷输入等；只存本机、即时生效、不进 `.mica/config.toml` | core 仅有模板创建用 `locale`/`tz_offset_minutes` 与系统 locale/时区探测；Web `App.tsx` 无主题切换/语言切换/快捷键/设置/本地偏好存储；`index.css` 仅 Tailwind 入口；无 i18n 字典 | UI 偏好存储方案（localStorage/浏览器）与设置 UI 全缺；无快捷键注册/冲突模型；无 i18n；无主题切换（虽有 dark: class 样式但无状态）；无日期/时区显示偏好；`search.aliases` 等关联配置缺失 | B-6（前端偏好模型/localStorage）、C-16（Web 主题/i18n/快捷键/编辑器设置） |

---

## 2. 设计稿其它页面与交互（Web 面板现状）

当前 Web 面板只有最小只读浏览器，以下均为设计稿页面/交互但 Web 尚未实现，建议统一归入 Web 面板批次，不在 core/API 重复造轮子。

| 项 | 设计稿要求 | 现状 | 缺口 | 建议批次 |
|---|---|---|---|---|
| 应用壳/导航 | 侧栏搜索、主导航（主页/收件箱/图谱/模板管理）、侧栏标签云、文件树、索引卡、头像昵称菜单（库健康/附件/回收站/设置/登出）、移动端底栏 | `App.tsx` 仅侧栏搜索框+标签胶囊+笔记列表+Reindex 按钮 | 无路由/视图切换、主导航、文件树、标签云四档/折叠、头像菜单、索引卡、移动端响应式 | C-0（Web 壳层/路由） |
| 主页 | 问候语取昵称、四项统计、最近编辑、库健康卡片、收件箱/新建入口、库动态（即将推出）、空库首启引导 | 无主页 | 无主页/统计/最近编辑/空库引导；库动态无活动日志接口（设计标即将推出） | C-17（Web 主页）、D-4（库动态） |
| 编辑器/阅读 | 块编辑/Tiptap、标题直接改 frontmatter、Markdown 源码模式、任务勾选、选中浮动工具栏、块手柄菜单、双链补全/渲染、附件嵌入、封面/图标、阅读进度、专注模式、外部修改冲突/服务断连状态、解析错误降级提示 | 只有 `ReactMarkdown` 只读渲染 + 标题/tags/反链展示 | 无编辑/保存/自动保存、源码模式、任务交互、块/选区工具栏、双链补全/未创建双链点击创建、附件嵌入/下载、封面/图标、阅读进度、冲突/断连/解析错误横幅；`expected_hash` 未在 Web 使用 | C-18（Web 编辑器，分阶段） |
| 文件树/目录 | 嵌套目录展开/折叠、目录图标、根/目录行内新建笔记/子目录、内联命名、目录菜单重命名/更换图标/移动/删除空目录、笔记更多菜单（重命名/移动/版本历史/存为模板/复制/移到回收站） | 无文件树/目录 UI | 无树数据组装（可由 `/api/notes`+`/api/folders` 组合）、无目录/笔记操作 UI、无目录图标（后端字段也缺）、无内联命名/冲突加后缀语义、无创建副本/版本历史/存为模板菜单 | C-10（文件树与文件操作）、B-4（语义定版）、D-5（创建副本） |
| 命令面板/全局搜索 | `⌘K` 搜索笔记/标签/命令；`#标签` 模式；快捷命令（新建/打开模板管理/设置/重建索引等）；搜索结果高亮 | 无命令面板 | 无 cmdk/键盘导航/命令注册/搜索融合；无快捷键绑定 | C-14（命令面板/搜索） |
| 右栏属性/大纲/反链/提及/附件 | 属性（别名/标签/源文件/图标/封面）、大纲、本页统计、反链分组（已链接/未链接提及）、本篇附件列表、全库附件管理入口 | 只显示标题/tags/路径与简单反链列表 | 无属性编辑、大纲、统计、反链分组/上下文、未链接提及、本篇附件列表/移除引用、模板/历史入口 | C-19（右栏面板） |
| 设置页 | 通用/外观/编辑器/索引与搜索/文件与存储/快捷键/账号；库配置草稿+保存条；来源置灰；版本历史/远端推送；库维护（清空回收站等）；复制 env 配置 | 无设置页 | 见「Settings 读写」与「快捷键/语言/主题/UI 偏好」行；还需前端表单/校验/草稿状态/两段确认 | C-3（设置页） |
| 登录页/用户行 | 登录页接管未登录整页；用户名+密码；登录后侧栏头像昵称与登出；401 跳登录；昵称取配置 | 无登录 UI；`App.tsx` 请求不带处理 401/CSRF 逻辑（同源 fetch 默认带 cookie，但无状态处理） | 无 `/api/auth/me` 启动探测、登录/登出流程、昵称显示、401 重定向、token/会话失效提示；需适配第 1 批安全改动 | C-12（Web 登录/用户行） |
| 附件/回收站/健康/标签/模板/历史/图谱/收件箱页 | 见重点清单各行 | 均无 Web 页面 | 见各重点项；这些是 Web 面板下一阶段主要工作量 | C-1..C-15 |
| 移动端/响应式/动效/可访问性 | 三栏→抽屉→手机底栏；触控目标 36–42px；Magic UI 状态动效（Border Beam/Blur Fade/Animated List/Number Ticker/Lens 等）；`prefers-reduced-motion`；全站 Tooltip/自研下拉/开关/分段控件 | 无响应式布局/动效/组件体系；仅 Tailwind 基础与 shadcn button | 无移动端断点/抽屉/底栏、无动效与减动效、无统一下拉/Tooltip/Toast/分段控件/键盘可访问性；当前 `App.tsx` 仅桌面双栏 | C-20（Web 设计系统/响应式） |

---

## 3. 设计稿标注「即将推出 / MVP 后」项对照

| 项 | 设计稿标记 | 当前代码现状 | 缺口 / 结论 | 建议批次 |
|---|---|---|---|---|
| 收藏 | 侧栏收藏区与笔记菜单均标「即将推出」，存储方式未定 | 无 | 先定存储（建议 frontmatter 或本机偏好），再做 core/API/CLI/UI | D-3 |
| 全局图谱 | 图谱模式切换标「全局图谱 · 即将推出」 | core/API/CLI 已支持无 center 全图导出；Web 无图谱 UI | 后端可用，UI 与产品口径需定是否仍标即将推出；与局部图谱一起做 Web 渲染 | D-1 / C-13 |
| 封面/图标 | UI 标「封面 · 即将推出」「更换图标（即将推出）」；规格页列 MVP 后 | 第 6 批已实现 cover/icon 字段校验、解析、API、CLI、模板、cover 引用保护与 rename 改路径；Web 无；文件夹图标无 | 后端已落地，需更新设计稿/产品口径并从「即将推出」升级；补 Web 封面/图标编辑与文件夹图标 | B-3 / C-9 |
| 模板管理 | UI 多处标「即将推出」；规格页列 MVP 后 | 第 5/6 批已实现 core/CLI/API 模板列表/渲染/保存/删除/校验；Web 无；缺模板编辑/新建空白/复制/说明/使用次数 | 后端大部分已落地，缺完整模板 CRUD 字段与 Web 模板画廊/编辑页；统一设计稿标注 | A-10 / C-11 / B-3 |
| 附件文本搜索 | 设置行标「即将推出」，开关禁用 | 未实现（搜索只索引 Markdown 纯文本） | 需索引 PDF/文本附件并扩搜索，属 MVP 后 | D-6 |
| 全库待办视图 | 规格页列 MVP 后；编辑器有任务 | core 有 `list_tasks`（按 note/tag/checked 过滤），但无 API/CLI/Web | 补 API/CLI + Web 待办页；当前无 `/api/tasks` | A-13 / C-21 |
| Mermaid / 数学公式 / 提示框 / 附件卡片 | 斜杠菜单与编辑器标「即将推出」 | 无解析/渲染支持（Markdown 中仅普通文本/代码块；core 不解析扩展块） | 需定 Markdown 扩展块契约、渲染与源码往返；属 MVP 后 | D-7 |
| 库健康一键修复 | 健康页按钮标「即将推出」，规格页列 MVP 后 | audit 只读；无移除死链/移除引用/标记已处理写接口 | 需设计安全写操作（基于 span 校验/事务）与审计状态；MVP 内保持只读 | D-2 |
| 主页库动态 | 主页区块标「即将推出」 | 无活动日志/事件流 API | 需活动日志存储或基于 git/mtime 推导；设计明确标即将推出 | D-4 |
| 创建副本 | 笔记菜单标「即将推出」 | 无 API/CLI；可用现有 create + 内容复制组合但未提供 | 补 core/CLI/API（可基于 create/事务） | D-5 |
| 收件箱归档 | 收件箱归档按钮标「即将推出」 | 无归档模型（只有 promote 转正式笔记）；设计未定归档去向 | 需先定归档语义/目录/状态，再实现 | D-8 |
| 文件夹图标 | 目录菜单「更换图标」标「即将推出」 | 无文件夹元数据/图标字段/API/UI；当前图标仅笔记 frontmatter | 需定文件夹元数据存储（如 `.mica/folders.toml` 或目录 marker），不进正文；再补 API/UI | D-9 |
| 导出 / MCP / 多用户 / 仓库切换 / init / 导入向导 / 代码块运行 / 数据库视图 / 常驻装饰动效 | 规格页「不做 / 已删除」 | 无对应入口；init 命令已删除；无导出/MCP/多用户 | 符合设计「不做」；无需补齐 | 不做 |
| 本地 serve 自动转发 CLI | 规格页后置优化 | CLI 仅显式 `--server`/`MICA_SERVER` 才远程；不自动探测本地 serve | 后置优化，非当前验收缺口 | 后续 |

---

## 4. 已实现 / 基本实现项（gap plan 中已补齐）

以下条目在 gap plan 写于 `7618dc3` 时缺失或冲突，当前代码已落地（接口存在，部分 UI/字段仍有上表缺口）：

- 索引冲突项：`--reindex-interval` 默认 0；watcher 溢出/失败置 `needs_rebuild` 不自动重建；`init` 命令删除；`GET /api/index` 状态接口；`POST /api/reindex` 与 `mica reindex` 本地/远程统一规则。
- 回收站：软删除、列表、恢复、单条彻底删除、清空、meta/内容原子顺序、冲突 409、诊断降级；API/CLI（缺单条 purge CLI）。
- 附件：`attachments.directory` 配置、上传（单文件）、列表/孤儿、删除保护（force）、`/api/asset` 安全文件服务（CSP/nosniff/附件目录限定）、CLI list/orphans；缺批量孤儿清理/多文件上传/CLI upload-delete。
- 设置：`GET/PUT /api/config`、来源标注、env/cli 覆盖冲突 409、差异写 `.mica/config.toml`、原子保存、`.mica/templates/`（固定）/`attachments.directory`/history.* 配置；缺设计新增开关与 CLI config。
- 标签：全库 rename/merge/delete（dry-run、原子事务、格式保留、YAML 行级保注释、TOML/JSON 保格式、索引 warning）、`#` 标签搜索、API/CLI 对齐；缺家族/最近使用/批量多标签删除与 Web 页。
- Inbox：捕获/日期分组/promote 别名与改链/事务/CLI capture/API；缺 CLI list/promote、字段与 Web 页。
- 未链接提及：标题/别名检测、安全范围、span 校验、转双链、API；缺 CLI/Web 与路径统一。
- 版本历史：Git 状态/初始化（半成品恢复）/历史/旧版本读取/恢复（自动提交未提交修改 + `pre_restore_commit`）/core 写后自动提交（限定文件范围、敏感文件警告）/可选 push/API；缺 CLI、Web 与 `--follow`/路径统一。
- cover/icon：字段校验、解析、API/PATCH/CLI、模板、cover 纳入 assets/audit/附件保护、rename/move 改相对 cover；缺 Web 与文件夹图标。
- 文件操作：建目录/移动/目录移动/改链/事务/dry-run/API/CLI；缺删除目录、撞名策略定版、目录图标、Web 文件树。
- 模板：存储/变量替换/时间/偏移/时区/locale/UTC 时间戳/cursor UTF-16/frontmatter 展开/坏 frontmatter 诊断/路径与 symlink 防护/大小上限/列表/读取/保存/删除入回收站/CLI/API/远程；缺模板编辑/新建空白/复制/说明/使用次数/Web。
- 授权与远程：单用户用户名/昵称/密码登录、会话 CSPRNG+过期+上限、登录限速、Bearer 大小写不敏感、Cookie 属性、Host/Origin 校验、旧 auth.toml 警告、Debug 脱敏、`/api/auth/*`；CLI `--server`/`MICA_SERVER`/`MICA_API_TOKEN` 远程转发、DIR 冲突报错、reindex 规则统一；缺 Web 登录/用户行与 env 命名统一。
- 安全/一致性：跨进程写锁、CAS `expected_hash`、写事务回滚、span 校验、单文件失败降级/诊断、`needs_rebuild`、模板路径安全、YAML 保注释、DTO `deny_unknown_fields`、asset CSP/nosniff、config 原子写、read_asset_bytes 目录限定、凭据不落盘等。

---

## 5. 建议分批

### 批次 A：接口补齐与契约定版（core/CLI/API，先不改 Web 大改）

- **A-1** 补 `mica trash purge <id>`（对应 `DELETE /api/trash/{id}`），统一 trash CLI/API 输出。
- **A-2** 补附件批量/多文件上传（multipart 多 part）、`POST /api/attachments/cleanup-orphans`（两段确认参数）及 CLI `attachments upload/delete/cleanup-orphans`；扩展 `AttachmentInfo`（类型/目录/added 等可选字段）。
- **A-3** 补 `mica config get/set`（或 `config show/update`），与 `GET/PUT /api/config` 同参数/JSON/冲突语义。
- **A-4** 对齐 `mica index` 本地/远程输出；可增加 `--json`。
- **A-5** 标签元数据：`GET /api/tags` 增加最近使用、家族汇总/子标签计数（新增可选字段），并评估批量删除/批量整理 API（保持旧字段兼容）。
- **A-6** 补 `mica inbox list/promote`（对应 `GET /api/inbox`、`POST /api/inbox/{id}/promote`），扩展 InboxItem 可选摘要/来源字段（若定版需要）。
- **A-7** 补 `mica mentions list/link`；统一提及 API 路径契约（当前 `/api/mentions/{*path}`、`/api/mentions/link/{*path}` vs gap plan 的 `/api/note/<path>/mentions`，选一版并文档说明）。
- **A-8** 补 `mica history status/init/log/show/restore`；`note_history` 加 `--follow`；统一 history API 路径与 gap plan 文档。
- **A-9** 文件操作定版：明确「rename 标题 vs 文件路径」语义；补删除空目录 API/CLI；移动撞名后缀或 409 策略按设计稿定版。
- **A-10** 模板补齐：`POST/PUT /api/templates`（新建空白/编辑）、复制模板、`TemplateInfo` 增加说明/使用次数/更新时间（可选字段）、CLI `template create/edit/copy`，并补 `--title` 选项或文档说明与 `create --template` 的对应。
- **A-11** 补 `/api/tasks` + `mica tasks`（若全库待办视图纳入下一阶段）。
- **A-12** 同步 API 契约文档（history/mentions/templates/CLI 对应关系），消除 gap plan 与实现路径/环境变量名差异。

### 批次 B：配置模型、凭据命名与 UI 偏好定版

- **B-1** 评估并加入 `search.aliases`、`search.tags`（搜索参与开关）到 `VaultConfig`/resolved/API/env；`attachments.paste_image` 若 Web 需要粘贴保存再落配置。
- **B-2** 定义 Web UI 偏好存储（localStorage/本机，不进 `.mica/config.toml`）：主题、语言、字体、字号、行高、时区显示、日期格式、快捷键、新建位置、捕获后打开、紧凑侧栏等；给出 schema/版本/迁移与恢复默认。
- **B-3** 统一设计稿「即将推出」与已实现能力的口径：cover/icon、模板、全局图谱后端已可用，更新设计稿标注或明确 UI 上线条件。
- **B-4** 文件操作语义定版（重命名只改标题 vs 改文件路径、移动撞名、目录删除/图标），同步设计稿与 API/CLI 行为。
- **B-5** 凭据 env 命名定版：设计稿 `MICA_USERNAME`/`MICA_NICKNAME`/`MICA_PASSWORD` vs 代码 `MICA_AUTH_*`，建议兼容别名并更新文档；明确用户名/昵称是否允许进 `.mica/config.toml`（当前不落盘）。

### 批次 C：Web 面板按设计稿补齐（主要工作量）

建议按页面依赖顺序拆小批：

- **C-0** 应用壳/路由/API 客户端（错误/401/加载/Toast）+ 设计令牌/主题基础 + i18n 框架（默认 English，可切中文）。
- **C-12** 登录页/登出/`/api/auth/me` 探测/用户行昵称（依赖授权 API，已就绪）。
- **C-3** 设置页：库配置草稿/差异保存/来源置灰/凭据 env 复制/文件与存储/索引与搜索/编辑器偏好/快捷键/账号；依赖 B-2。
- **C-4** 索引卡与 `needs_rebuild`/诊断横幅、重建索引状态。
- **C-10** 文件树/目录/笔记操作/内联命名/移动重命名菜单（依赖 A-9/B-4 定版）。
- **C-18** 编辑器/阅读：先做 Markdown 源码编辑 + 自动保存/CAS、任务勾选、双链/反链、属性/封面/图标，再逐步块编辑/Tiptap/选区工具栏/块手柄/双链补全；解析错误/断连/外部冲突状态。
- **C-14** 搜索页/命令面板/`#标签` 模式/快捷键。
- **C-1** 回收站页 + 两段确认；**C-2** 附件管理页（列表/筛选/搜索/上传/删除确认/孤儿清理/Lens）；**C-5** 标签管理页；**C-6** 收件箱页；**C-15** 库健康只读页；**C-8** 版本历史页；**C-11** 模板管理/编辑/新建选模板；**C-13** 局部图谱（力导向/深度/标签节点）；**C-9** 封面/图标/文件夹图标。
- **C-17** 主页/统计/最近编辑/空库引导；**C-19** 右栏属性/大纲/提及/附件；**C-20** 响应式/移动端/动效/可访问性/自研控件。

### 批次 D：设计稿明确标「即将推出 / MVP 后」的后续能力

- **D-1** 全局图谱（后端已有，补 Web 模式切换与产品口径）。
- **D-2** 库健康一键修复（先设计安全写接口/span 校验/事务/审计状态）。
- **D-3** 收藏（先定存储方式）。
- **D-4** 主页库动态（活动日志或推导方案）。
- **D-5** 创建副本。
- **D-6** 附件文本搜索。
- **D-7** Mermaid / 数学公式 / 提示框 / 附件卡片扩展块（先定 Markdown 契约与源码往返）。
- **D-8** 收件箱归档（先定归档去向/状态）。
- **D-9** 文件夹图标（先定目录元数据存储）。
- **不做**：导出、MCP、多用户/分享/仓库切换、导入向导、代码块运行、数据库视图、常驻装饰动效。

---

## 6. 验收提示

- 下一阶段若以「设计稿可演示」为目标，优先顺序建议：**A-12/B 契约定版 → C-0/C-12/C-3/C-4 → C-10/C-18/C-14 → C-1/C-2/C-5/C-6/C-8/C-11/C-13/C-15 → D**。
- 每批仍应遵守已定原则：core 先行、CLI/API 一一对应、文件为唯一真相源、凭据不落盘、全量重建/清空回收站/彻底删除/孤儿清理只手动且两段确认、不自动 init、自动提交在 core 写后钩子且附件不进 Git。
