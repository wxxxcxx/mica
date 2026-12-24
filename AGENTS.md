# Mica — 项目交接说明

> 给接手开发的 agent 的上下文。用户原话需求 + 当前状态 + 待办。

## 一句话

**Mica** 是用户的个人 Markdown 知识库：**纯 Markdown 文件夹是唯一真相源**，一个 Rust 库解析元数据（标签、日期、正反向链接），一个 CLI 做管理，CLI 内置一个 React Web 面板（单二进制）。

## 环境

- 仓库：`lab:/home/woz/Projects/mica`（用户 `woz`，Debian 13，`ssh lab` 从 hermes 可进，`sudo -u woz -H bash -lc '...'`）
- 工具链：`cargo 1.100.1`（`~/.cargo/bin`）、`bun 1.5.0`（`~/.bun/bin`）、`build-essential`
- git 已初始化，有两次提交（scaffold / web panel）；没有 remote
- 用户用中文交流；偏好简短命令、直接用 terminal

## 架构（用户定的）

```
crates/
  mica-core/   Rust 库：解析 Markdown 元数据（frontmatter、标签、日期、[[链接]]、反向链接）
  mica-cli/    CLI + axum 服务（bin: mica），用 rust-embed 把 web 面板打进二进制
  mica-web/    React + TypeScript + Tailwind v4 + shadcn/ui（Vite 构建到 dist/）
```

技术选型（用户确认过）：**React + shadcn/ui** 熟悉；前端用 Vite 静态 SPA（不用 Next.js），`rust-embed` 内嵌进 CLI；后端 **axum**。

## 已完成（scaffold）

- `mica-core`：`NoteMeta { title, tags, dates, links }` + `parse_note(&str)` —— **手写骨架**：只解析 frontmatter `tags:`/`created`/`updated`/`date`、第一个 `# ` 标题、`[[wiki links]]`（支持 `|alias`）。**还没有内联 `#tag`、Markdown 链接、反向链接索引。**
- `mica-cli`：
  - `mica parse <note.md>`
  - `mica tags [dir]`
  - `mica serve [--port 7717] [--root dir]`（默认绑 `127.0.0.1`）
  - API：`GET /api/notes`、`GET /api/note/{*path}`（含 `content` + `backlinks`）、`GET /api/tags`、`GET /api/graph`
  - 静态资源 fallback 到内嵌 `index.html`（SPA fallback）
- `mica-web`：`App.tsx` 侧栏（搜索框 + 标签过滤 + 笔记列表）+ 正文（react-markdown + remark-gfm）+ 反链列表；`vite.config.ts` 把 `/api` 代理到 `127.0.0.1:7717`
- 已验证：`bun run build`、`cargo test`、`cargo build`、`mica serve` 返回 200 及 JSON

## 待办（按优先级）

1. **mica-core 真正解析 Markdown**：用 `pulldown-cmark`（或同类）替代手写解析；frontmatter 用 YAML 解析；提取内联 `#tag`（注意别把 `# 标题`、代码块里的 `#` 当标签）；日期（frontmatter + 文件名/内容里的日期）；链接：`[[note]]`、`[[note|alias]]`、相对 Markdown 链接 `[x](note.md)`；链接解析规则（按文件名 stem / 标题 / 相对路径，大小写不敏感）
   - **frontmatter 格式**：主 YAML（`---`），可选 TOML（`+++`，Hugo/Zola），JSON（`{...}`）低频可选；按首行分隔符嗅探
   - 值类型宽容归一化：`tags` 可能是数组 / 逗号字符串 / 多行列表 → 统一 `Vec<String>`；`date` 统一 ISO 字符串
   - 元数据记 `frontmatter_format: yaml|toml|json`，**写回时保持原格式**（别把 TOML 改成 YAML）；无 frontmatter 的文件按无元数据处理（标题取 H1，标签只从内联 `#tag` 来）
2. **反向链接**：全库索引，算 backlinks（现在 `api_note` 是临时扫全库算的）；忽略 `.git`、`node_modules`、`target`、隐藏目录
3. **CLI 命令面**：补 `list`、`search`、`backlinks`、`links`、`graph` 等；考虑 `mica serve --open`；release 构建（`cargo build --release`，单二进制）
4. **Web 面板**：写能力（新建/编辑保存 → 需要写 API：`POST/PUT /api/note/{*path}`，注意路径越界校验）；图谱视图（`/api/graph` 已给数据）；刷新/文件变更（可选 SSE）；shadcn/ui 组件补齐（目前只有一个 `Button`）
5. **测试**：core 解析单测、API 集成测试；`cargo test`
6. 其它：`README` 维护；用户之后可能要 GitHub remote（先别擅自建）

## 约定与偏好

- **数据格式优先**：文件是纯 `.md`（frontmatter 用 YAML `---`），任何功能都不能让数据离开文件夹；不引入数据库作为真相源
- 用户对命名统一敏感：包名 `mica-core` / `mica-cli` / `mica-web`，二进制 `mica`，不要 `mica2`/`mica-v2` 这类数字拼接
- 项目名 **Mica**（云母，层叠薄片；替代 Obsidian 的“轻量版黑曜石”意象），license MIT
- 代码注释/文档英文，和用户沟通用中文
- 用户不喜欢绕：命令用 terminal 直接跑；改动系统/安装新工具前先问；不要手改用户配置文件
