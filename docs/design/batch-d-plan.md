# Batch D：补齐剩余功能（分三批，逐批提交、逐批验收）

> **现行口径（2026-12-27 更新）**：本文为历史批次计划，D1–D3 主体已落地。过期表述以现行口径为准：收件箱归档在 `Inbox/archive/`（默认目录大写、可配置，ADR 0012），不是 `inbox/archive/`；图谱页默认全局、全部深度、无深度控件，局部图谱只在右面板固定深度 1；「即将推出」标注已全部移除。

仓库 /home/woz/Projects/mica。设计依据 docs/design/ui-design.html 与 mica-core-cli-gap-plan.md。
通用约束：core 先行，CLI/API 一一对应同参数同 JSON；写路径走现有事务/CAS/跨进程锁；不 push；每批一个 commit，commit 前 cargo test 全绿 + 前端构建通过（涉及 web 时）；未知字段 deny_unknown_fields 保持；凭据不落盘；用户可见文案中英双语、不暴露内部机制。

## D1 后端数据功能（core+CLI+API，不动 web）
1. 收藏：存 frontmatter `favorite: true`（理由：文件即数据、外部编辑器/Agent 可见、随 git 版本走；不用 .mica 状态文件避免与文件漂移）。core: set_favorite(note, bool) 走 frontmatter patch 保格式；列表查询支持 favorite 过滤；NoteSummary 带 favorite。CLI `mica favorite <note> [--off]` / `mica list --favorite`；API `POST /api/notes/{id}/favorite {favorite}`、列表 query `favorite=true`。
2. 创建副本：core duplicate_note(note) -> 新笔记，同目录，标题加「 副本」/「 copy」按 locale 参数，文件名冲突 -2 递增，frontmatter created/updated 新生成、aliases 清空（避免冲突）、favorite 保留、tags/icon/cover 保留，正文原样。CLI `mica duplicate <note>`；API `POST /api/notes/{id}/duplicate`。
3. 收件箱归档：归档 = 移到 `inbox/archive/`（保留时间戳文件名），不进回收站、不删；inbox 列表默认不含 archive 子目录；可取消归档移回 inbox/。CLI `mica inbox archive <note>` / `mica inbox unarchive <note>` / `mica inbox list --archived`；API 对应端点。链接改写走现有 move 逻辑。
4. 文件夹图标补齐：后端已有部分支持，核查并补齐 set/clear/list 返回；存储 `.mica/folder-icons.toml`（路径->emoji），文件夹移动/重命名时同步更新键，删除时清理；CLI `mica folder icon <dir> [emoji|--clear]`；API `PUT /api/folders/icon`、文件树接口带 icon。
5. 库动态：core activity 查询，来源 = git 历史（若开启）+ 文件 mtime/created 兜底；事件类型 created/updated，带 note id、标题、时间；不归因到具体 Agent/人（watcher 无法归因，禁止假装）。CLI `mica activity [--limit N]`；API `GET /api/activity?limit=`。
6. 库健康一键修复：audit 问题逐项可修复：broken link -> 移除链接保留文本 或 创建目标笔记（二选一参数）；missing asset -> 移除引用；orphan -> 标记已处理（存 .mica/health-dismissed.toml，audit 重算时过滤，文件变化后自动失效）；ambiguous -> 改为全路径链接。core repair 函数走事务+CAS；CLI `mica audit repair <issue-id> --action ...`；API `POST /api/audit/repair`。issue-id 必须稳定可定位（类型+源文件+目标），修复前复核问题仍存在。
验收：新增集成测试覆盖每项（含冲突、归档往返、图标随移动、dismiss 失效、repair 复核）；cargo test 全绿。

## D2 搜索与图谱后端
1. 全局图谱：core graph 查询支持 scope=global（全部笔记+标签节点、双链边），与 local（中心+深度）同一 DTO；大库保护：节点上限参数默认 2000，超限返回 truncated 标记。CLI `mica graph [--global|--center <note> --depth N]`；API `GET /api/graph?scope=global|local&center=&depth=`。
2. 附件文本搜索：索引文本类附件（txt/md/csv/json/log 等纯文本，大小上限 1MB/文件），PDF 提取若无现成依赖则只做文本类并在设置文案如实说明（不假装 PDF）；search 结果区分 note/attachment 类型，附件结果带路径与 snippet；配置 search.attachments 开关真正生效（设置页去掉即将推出）。增量：watcher 附件变化更新索引；重建全量包含。
验收：集成测试（全局图谱节点边、截断、附件命中、开关关闭不命中、附件改名后索引更新）；cargo test 全绿。

## D3 Web 接入 + 触屏拖拽
1. 接入 D1/D2 全部功能并去掉对应「即将推出」标注：收藏（侧栏收藏区真实数据、顶栏星标可点、笔记菜单）、创建副本（笔记菜单）、收件箱归档/取消归档与已归档视图、文件夹图标（目录菜单更换图标、树上显示）、主页库动态（真实数据）、库健康一键修复按钮（逐项动作+确认）、全局图谱（力导向全深度、无深度控件、与局部切换）、附件搜索结果展示与设置开关启用。
2. 触屏拖拽：文件树笔记/文件夹长按拖拽移动（Pointer Events 统一鼠标/触屏），拖拽中高亮目标目录、自动滚动、松手确认移动、取消回弹；移动端可用。
3. 中英双语补齐新文案；移动端各页不溢出。
验收：前端构建通过；cargo test 全绿；手动核对清单写进 commit message 或回复。

每批完成回复：commit hash、改动文件、测试结果、与方案偏差（如有）。
