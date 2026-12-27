# Mica core / CLI 功能缺口清单与实现方案

> **现行口径（2026-12-27 更新）**：本文为历史缺口清单，主体已落地。目录与配置表述已被 ADR 0012 取代：`.mica.toml` → `.mica/config.toml`，`inbox/` → `Inbox/`、`assets/` → `Assets/`（均可配置，旧布局打开库时自动迁移），模板在 `.mica/templates/`；图谱页默认全局全部深度、局部图谱只在右面板固定深度 1；「即将推出」标注已移除。

> 对照 UI 设计稿（space `mica-bi-ji-ui-she-ji-gao`）与仓库 wxxxcxx/mica 现状（2026-12-25 00:02 核查，HEAD `7618dc3`）。
> **M5 内存索引已实现**：rusqlite 已移除，Rayon 并行扫描 + tantivy 内存 BM25 + arc-swap 原子切换，LiveVault 常驻增量维护，`POST /api/reindex` 与 `mica reindex` 已有，Web 面板有 Reindex 按钮。
> 已有能力：解析（frontmatter title/tags/aliases/created/updated、双链、任务、标题、附件引用）、内存 BM25/模糊搜索、标签计数、图谱、反链、审计、建/改/重命名改链、watcher 增量、`.mica.toml` 基础配置、HTTP API、React 面板。

## 与已定原则的冲突（需改代码）

- **定时重建**：`mica serve --reindex-interval` 默认 3600 秒自动全量重建；已定原则是只手动触发。改为默认 0（关闭），保留参数供想开的人。
- **watcher 自动重建**：事件溢出/批量 50+ 文件自动全量重建；已定原则是提示用户手动重建。改为置「待重建」状态由 UI 横幅提示，手动触发。
- **init 命令**：仍存在（交互向导）；已定删除。
- **术语**：代码用 reindex（`POST /api/reindex`、`mica reindex`），设计稿统一叫「重建索引」；接口名保留 reindex 即可，UI 文案用重建索引，不必改 API。

## 已定原则（实现时遵守）

- 单用户、单仓库，无分享/多用户/仓库切换；不做导出。
- 零配置启动：无配置文件也能跑；面板保存只把差异项写进笔记库 `.mica.toml`。
- 配置优先级：命令行 > 环境变量 > `.mica.toml` > 内置默认值；被环境变量覆盖的项，面板置灰标注来源。
- UI 偏好（主题/字体/字号/时区）与内核配置分离，前者不进 `.mica.toml`。
- 删除 `init` 命令；全量重建与清空回收站只手动触发，无定时校准、无 retention_days。
- Markdown/frontmatter 时间存 ISO 8601 UTC，Web 按时区显示本地时间。
- 附件保留原文件名，同名加后缀；粘贴图片无原名用时间戳名。
- 标签搜索用 `#` 开头进入标签模式；标签样式中性统一带 # 前缀。
- 块级命令归句首手柄菜单，选中浮动菜单只留选区格式。

---

## P0：UI 已画、core 接不上

### 1. 回收站
- 现状：删除直接删文件（无软删除）。
- 方案：删除改为移动到 `.mica/trash/<时间戳>-<原路径>`，附带元数据（原路径、删除时间 ISO）；API：`GET /api/trash`、`POST /api/trash/:id/restore`、`DELETE /api/trash/:id`、`POST /api/trash/empty`；CLI：`mica trash list|restore|empty`。不自动清理，手动清空。回收站内不进索引/图谱；恢复路径冲突时提示。

### 2. 附件管理
- 现状：只解析附件引用、审计缺失附件；设计稿已补附件管理页。
- 方案：附件目录配置 `attachments.dir`（默认 `assets/`）；API：`POST /api/attachments`（multipart 上传，保留原文件名、同名加后缀，返回相对路径）、`GET /api/attachments`（路径/大小/引用笔记/是否孤儿）、`GET /api/asset/<path>`（文件服务，防目录穿越）、`DELETE /api/attachments/<path>`；CLI：`mica attachments list|orphans`。删除被引用附件返回引用列表要求确认。

### 3. 设置读写 API 与配置扩展
- 现状：`.mica.toml` 只有 frontmatter 格式、忽略列表、分词器、命名模板；无读写 API；init 向导仍在。
- 方案：`GET /api/config` 返回生效值 + 来源（cli/env/file/default）；`PUT /api/config` 只接受可面板编辑的内核项，写差异项到 `.mica.toml`，被 env 覆盖的项拒绝并说明。新增配置项：`attachments.dir`。环境变量映射 `MICA_*`。删除 `init` 命令及向导代码。

### 4. 索引状态接口（重建已实现，缺状态）
- 现状：`POST /api/reindex`、`mica reindex`、Web Reindex 按钮已有；无状态查询；定时/自动重建与已定原则冲突（见上）。
- 方案：补 `GET /api/index`（笔记数、最后全量重建时间 ISO、耗时、是否重建中、是否待重建）；`--reindex-interval` 默认改 0；watcher 溢出改置待重建状态 + UI 横幅，手动触发。

## P1：设计稿有、可以稍后

### 5. 标签全库操作
- 现状：计数 + 单篇加标签；设计稿已补标签管理页与 # 标签搜索模式。
- 方案：`POST /api/tags/rename`（全库重命名，含 frontmatter 与正文 #标签，格式保留、原子写、dry-run 预览）、`POST /api/tags/merge`、`DELETE /api/tags/:tag`；CLI 同名子命令。搜索 API 支持 `#tag` 模式参数。

### 6. 收件箱
- 现状：命名模板只有 slug，无 inbox 概念。
- 方案：`POST /api/inbox` 快速捕获，文件 `inbox/YYYY-MM-DD-HHmm.md`（同分钟撞名 -2），frontmatter 写 title 与 created ISO；`GET /api/inbox` 按日期分组；`POST /api/inbox/:id/promote` 移出 inbox 保留时间戳文件名并登记时间戳为别名；CLI `mica capture "文本"`。

### 7. 未链接提及
- 现状：审计有死链/孤儿，无提及检测。
- 方案：标题+别名正文匹配（排除已有双链与代码块），`GET /api/note/<path>/mentions`，`POST /api/note/<path>/link-mention` 转双链。走内存索引标题表。

### 8. 版本历史（要做，用户 2026-12-24 定；自动提交路线 2026-12-25 定）
- 现状：无；设计稿已补入口与界面。
- 方案：复用 Git + 自动提交。`GET /api/note/<path>/history` 读 `git log`，`GET .../history/:rev` 读旧版本，恢复走写回为新编辑（两段确认）。
- 无 Git：版本历史页显示「未开启」，提供「开启版本历史」按钮，用户点击后才 `git init` 并首次提交，不自动 init。
- 附件过滤：附件默认不进 Git；Mica 生成/追加 `.gitignore` 排除附件目录（`assets/`）与 `.mica/`，只跟踪 Markdown 与 `.mica.toml`；不覆盖已有 `.gitignore`，只追加缺失行。
- 自动提交：仅 serve 常驻模式；文件变更静默 5 分钟 debounce 后提交整个库的 Markdown 变更（含外部编辑器修改）；消息自动生成（`mica: <时间>, N files changed`）；作者 `mica <mica@localhost>` 与用户提交区分；仓库处于 merge/rebase 等中间状态时跳过本轮；CLI 一次性命令不提交。
- 可选远端推送：配置 `history.remote` + `history.auto_push`（默认关）；认证走系统 git 凭据（SSH key/credential helper），Mica 不存密码；push 失败不阻塞本地提交，界面提示上次推送失败并下轮重试；远端冲突不自动 merge，提示用户手动处理。

### 9. 封面/图标约定
- 现状：frontmatter extra 兜底。
- 方案：`cover`（附件相对路径或 URL）、`icon`（emoji 或附件路径）一等字段，解析/API/PATCH 支持。

### 10. 文件操作 API
- 现状：建笔记/重命名有 API；建目录、移动、目录重命名无。
- 方案：`POST /api/folders`、`POST /api/move`（笔记/目录移动并改链）、目录重命名改链。设计稿文件树创建三件套依赖此项。

## P2：可以晚点

### 11. Agent 访问（CLI/API 一一对应 + 远程模式 + 鉴权，2026-12-25 定）
- 现状：CLI 与 API 大体对应但参数未完全对齐（new/edit vs create/patch）；`mica reindex --server` 已有远程先例；HTTP API 无鉴权、无 MCP。
- 原则：新功能先落 core，再同时接 CLI 与 API，参数与 JSON 输出保持一致；CLI 与 API 是同一能力的两个薄壳。
- 本地模式（默认）：CLI 直连 core 操作本地库，无 serve 也能用。
- 远程模式：`--server <url>` 或环境变量 `MICA_SERVER` 使 CLI 变为 API 客户端操作远程实例；优先级 `--server` 参数 > `MICA_SERVER` > 本地直连，与配置优先级体系一致。远程路径做通用转发层，不逐命令手写。
- 访问令牌：远程模式必须带令牌，`MICA_API_TOKEN` 环境变量传递（不进命令行历史），API 校验 bearer token；本地直连不需令牌。serve 绑定非本机地址时强制要求配置令牌，未配置拒绝启动或只读。
- serve 授权（单用户，不要多用户，2026-12-25 定）：配置用户名、昵称（界面显示名）、登录密码（命令行/环境变量可明文配置）；API Token 只配一个（用户 2026-12-25 定，多个环境变量不好配），Token 直接明文配置。密码与 Token 明文经命令行参数或环境变量（`MICA_API_TOKEN`）传入，**不落 `.mica.toml`**——自动提交跟踪 .mica.toml 且可选推送远端，凭据落盘会进 Git 历史（2026-12-25 核对发现）。用户名/昵称可进 .mica.toml。
- 自动转发（后置）：CLI 探测同库 serve 在跑时写命令自动走 API，避免双写延迟；语义一致使转发只是换通道。
- 不做 MCP（用户 2026-12-25 定）：Agent 访问靠 CLI + 一份 CLI skill 文档（命令面、--json 输出、MICA_SERVER/MICA_API_TOKEN 用法），Hermes 等能跑 shell 的 Agent 直接用。

### 12. 模板
- 方案：`templates/` 目录，`POST /api/notes` 增加 `template` 参数，变量 `{{title}} {{date}} {{time}}`。

### 不做
- 导出（用户定）：拷贝库目录即可。
- 全局图谱、代码块运行、数据库视图语义：设计稿已删/标后续。

---

## 建议顺序

1. 改冲突项：`--reindex-interval` 默认 0、watcher 溢出改待重建提示、删 init、补 `GET /api/index`。
2. #3 设置 API + 配置扩展。
3. #1 回收站、#2 附件、#10 文件操作 API。
4. #6 收件箱、#5 标签操作、#8 版本历史、#7 未链接提及、#9 封面/图标。
5. #11 CLI 远程模式与令牌、CLI skill 文档；#12 模板按需。
