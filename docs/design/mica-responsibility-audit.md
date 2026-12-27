# Mica 职责划分评估

> **现行口径（2026-12-27 更新）**：本文中的 `.mica.toml` 已被 ADR 0012 取代——库配置现为 `.mica/config.toml`、模板在 `.mica/templates/`，收件箱/附件为可见的 `Inbox/`、`Assets/`（可配置）；凭据不落盘的原则不变。本文保留为历史评估。

> 2026-12-25。对照设计稿规格页、gap plan、template spec、index design、editor hybrid design 与 lab 仓库现状（HEAD 5810a3a）。
> 基准原则（已定）：文件是唯一真相源；新功能先落 core，CLI/API 一一对应同参同 JSON；UI 偏好与内核配置分离；凭据不落 .mica.toml；渲染与块切分归 Web。

## 总评

大方向对：core 管文件/索引/写事务，CLI 与 API 是薄壳，Web 管渲染与交互。错位集中在三处：**展示语义渗进 core**（时区/locale/颜色）、**状态归属不一致**（收藏进 frontmatter、文件夹图标进 .mica/、UI 偏好进 localStorage，三种待遇）、**serve 层职责膨胀**（授权、历史自动提交、watcher 都挂在 mica-cli 的 server 里，与 CLI 本地模式行为分叉）。

## 高

### 1. 时区/locale 渗进 core 模板渲染
- 现状：template spec 定 `{{weekday}}` 随界面语言、`{{date}}` 按库时区；core `templates/vars.rs` 已带 Locale/时区逻辑，CLI 曾固定 UTC 出过凌晨差一天。
- 问题：界面语言是 UI 偏好（已定不进 .mica.toml），却决定 core 写进文件的文本；同一模板 CLI 与 Web 创建结果不同，违背同参同结果。时区同理：存储 UTC、显示本地已定，但模板把显示层概念写进了真相源。
- 建议归属：core 只接受显式参数 `now`（含时区偏移）与 `locale` 作为入参，不读配置、不读界面状态；默认值由调用方（Web 传用户时区/语言，CLI 传系统时区/环境语言）决定并在 skill 文档写明。`{{weekday}}` 输出语言由入参决定，不由 core 猜。

### 2. 状态归属三种待遇：收藏 / 文件夹图标 / UI 偏好
- 现状：收藏写 frontmatter `favorite: true`（文件即数据）；文件夹图标存 `.mica/folder-icons.toml`（旁路状态文件，随移动同步）；UI 偏好存浏览器 localStorage（换浏览器/设备即丢，且与单用户自部署、多端访问同一 serve 的场景冲突）。
- 问题：同为「用户状态」三种归属无统一判据。文件夹图标不进 Git（.mica/ 被 gitignore）、不随库拷贝迁移，与「拷贝库目录即导出」冲突；UI 偏好不跟人走，手机与桌面设置各一份。
- 建议归属：立判据——**属于笔记内容进 frontmatter，属于库结构进 .mica.toml 或库内文件，属于人进 serve 端用户偏好存储**。收藏保留 frontmatter；文件夹图标改为库内文件并纳入 Git 跟踪（或明确接受不迁移并写进规格）；UI 偏好上提到 serve（单用户，一份 JSON，经 API 读写，CLI 不需要对应命令——这是 CLI/API 不对称的合理例外，须在规格标注）。

### 3. serve 专属行为与 CLI 本地模式分叉
- 现状：版本历史自动提交、watcher 增量、授权 session 都只在 serve；CLI 本地直连不提交、不走锁外的一致性路径（跨进程锁已补）。同一写操作经 CLI 与经 API 的副作用不同（一个进 Git 历史，一个不进）。
- 问题：CLI/API 一一对应只对齐了参数与 JSON，没对齐副作用；Agent 经 CLI 改的笔记不进版本历史，历史页会缺段且无提示。
- 建议归属：自动提交下沉为 core 的写后钩子，serve 与 CLI 共用同一 debounce/提交策略（CLI 一次性命令可立即提交或登记待提交标记由 serve 拾取）；规格明确两种通道的副作用清单，差异必须是有意且可见的。

## 中

### 4. 授权边界：token 与 session 两套、本地直连零边界
- 现状：Web 登录 session、API bearer token、CLI 本地直连无鉴权；凭据明文 env/命令行不落盘已定。
- 问题：本地直连等于绕过授权——同机任何进程可读写全库，这是设计取舍但规格未明示威胁模型；session 与 token 权限等同（都能写），无只读档，Agent token 泄露即全库可写。
- 建议归属：授权归 serve 层（现状对），但规格写明：本地直连信任本机；token 可选只读范围（read/write 两档仍是单 token 配置加一个开关，不违背「只配一个」）。

### 5. 颜色等展示语义待落盘——别进 core 模型
- 现状：设计稿块颜色（文字色/背景色各 9 色）落盘格式待 core 定；core model 目前无 color 字段（好事）。
- 问题：一旦 core 为颜色加一等字段，展示语义就进了数据模型，且 Markdown 无标准表达，外部编辑器/Agent 看到的是私有语法。
- 建议归属：颜色归 Web 渲染层；落盘若做，用 HTML span 或 Obsidian 兼容的 `==高亮==` 类纯文本约定，core 只当普通正文不解析。混合编辑方案下结构块原文编辑天然兼容。

### 6. 搜索分词/排序与展示耦合
- 现状：`search.tokenizer` 在内核配置；附件文本搜索、标签模式、snippet 生成在 core query 层。
- 问题：分词是索引语义（归 core 对），但 snippet 截断、结果分组（笔记/附件/标签）是展示；core 返回展示形态会锁死 Web 改版，也让 CLI --json 背上 UI 结构。
- 建议归属：core 返回结构化命中（路径、字段、偏移、分数），snippet 与分组归 Web/CLI 各自渲染；tokenizer 保留 core 配置。

### 7. 库动态/健康修复的归因与状态
- 现状：库动态用 git 历史+时间戳兜底；健康一键修复含「孤儿标记已处理」状态（audit/dismissed.rs）。
- 问题：dismissed 状态存哪、是否进 Git、文件变化失效规则，都是状态归属问题（同第 2 条）；动态归因不假装到 Agent 是对的，但规格需写明它只是文件事件流。
- 建议归属：dismissed 与文件夹图标同一判据处理；动态归 core 查询、Web 只渲染。

### 8. 模板 cursor/clipboard 是交互语义进 core
- 现状：`{{cursor}}` 由 core 计算 cursor_offset 返回，`{{clipboard}}` CLI 读系统剪贴板（可选 feature）。
- 问题：光标是编辑器概念，偏移单位（字符/UTF-16）已出过修正；CLI 读剪贴板让 core 依赖桌面环境，远程模式行为不一致。
- 建议归属：cursor 标记保留在模板文本，core 只负责替换并报告偏移（现状可接受，但偏移单位须在 API 规格钉死为 UTF-16 以对齐 Web）；clipboard 一律由调用方传入，core/CLI 不读系统剪贴板。

## 低

### 9. 图谱布局与截断
- 现状：core 返回节点边、2000 上限截断；力导向布局 Web 做（对）。
- 问题：截断策略（按什么保留 2000）是数据语义，应在 core 规格写明并返回截断标记（已有），Web 不自行裁剪。
- 建议归属：现状基本对，补规格即可。

### 10. 配置来源标注与面板保存
- 现状：GET /api/config 返回生效值+来源，PUT 只写差异项，env 覆盖置灰（对）。
- 问题：用户名/昵称可进 .mica.toml、密码/token 不进——同一「账号」概念拆两处，面板保存时须防把凭据误写，靠实现自觉。
- 建议归属：配置 schema 在 core 层标注每项的 `secret`/`panel_editable` 属性，PUT 校验由 core 统一拒绝，而非 server 路由层各自判断。

### 11. 索引与真相源
- 现状：内存索引+watcher 增量+手动重建，文件为真相源（对）；附件文本进索引、模板不进索引。
- 问题：附件内容进索引使「索引可随时丢弃重建」仍成立，但附件改动触发增量更新的成本与笔记不同；模板排除靠目录约定，templates.dir 改到库根等绕过已修。
- 建议归属：现状对；规格补一句索引内容清单（笔记/附件文本/标签）与排除清单（模板/回收站/.mica），作为 core 契约。

### 12. 编辑器混合方案的块切分（已定 Web）
- 现状：hybrid design 第 4 节仍写「core 需提供块切分」，与 2026-12-25 已定「Web 做」冲突。
- 建议：更新 hybrid design 文档，块切分与组件渲染同归 Web，core 只提供原文片段 CAS 写回。

## 结论

无需推倒重来。优先处理 1–3（时区/locale 入参化、状态归属判据、自动提交下沉 core），其余多为规格钉死与边界标注。共同根源是：新功能落地时先问「这是内容、库结构、还是人的偏好/展示」再决定归属，而不是按实现方便就近放。
