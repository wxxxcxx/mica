# M1 Spec: `mica-core` 解析层与核心模型

## 1. 目标与边界

建立 `mica-core` 的**纯函数、零 IO**核心模型、Markdown/Frontmatter 解析层与链接消歧层。

- **设计参考**：功能一致的部分直接参考 **IWE**（`iwe-org/iwe`，尤其是 `liwe` 的纯解析与图数据分离思路）。
- **依赖原则**：积极使用成熟、活跃的现成 Rust crate，不重复造轮子。

### 范围内（M1 做）
1. **核心领域模型（`model`）与错误诊断（`error`）**：`NoteId`、`Span`、`FrontmatterFormat`、`Frontmatter`、`Heading`、`TagOccurrence`、`LinkOccurrence`、`LinkKind`、`AssetRef`、`AssetKind`、`TaskItem`、`CodeBlock`、`NoteTimestamps`、`ParsedNote`、`Diagnostic`、`DiagnosticKind`、`MicaError`。
2. **Frontmatter 解析（`parse::frontmatter`）**：按首行嗅探支持 YAML（`---`）、TOML（`+++`）、JSON（`{...}`），记录 `FrontmatterFormat` 与原文 `Span`；宽容归一化 `tags` / `aliases` / `created` / `updated` / `date`，保留任意自定义字段（`extra`）；损坏 frontmatter 容错降级并产出 `Diagnostic`。
3. **正文提取（`parse::body` + `parse::inline`）**：基于 `pulldown-cmark`（`into_offset_iter()`）提取大纲标题、嵌套 `#tag`（避开代码块/行内代码/标题/URL 锚点）、`[[wikilink]]`（支持 `|alias`、`#heading`）与 Markdown 相对链接、图片/附件引用、任务列表、代码块语言；所有语法元素携带原文 UTF-8 字节 `Span`。
4. **标题与时间规则**：
   - 标题回退链：`frontmatter.title` > 首个 H1 > 文件名 stem（去除 `.md`）。
   - 时间优先级：frontmatter `created`/`updated`（`date` 作为 `created` 兜底别名）优先，文件 `mtime`/`ctime` 由调用方注入兜底。
5. **链接消歧（`resolve`）**：纯内存 `LinkResolver` 与 `LinkResolution`，确定性优先级为「精确相对路径 > 全库唯一 stem（大小写不敏感）> aliases（大小写不敏感）> 标题 title（大小写不敏感）」，显式输出 `Resolved` / `Broken` / `Ambiguous`。

### 范围外（M1 不做）
- 不引入 SQLite、文件扫描、文件监听、可配置分词与 `mica init` 交互初始化（留 M2）。
- 不实现组合查询 DSL、图谱导出、`mica-cli` 架构改造（留 M3；M1 仅保证 `mica-cli` 编译与现有测试通过）。
- 不实现文件写入、frontmatter 写回、重命名链接更新（留 M4；M1 只负责保留 `Span` 与 `FrontmatterFormat` 为 M4 铺路）。

## 2. 依赖选型（不重复造轮子）

`crates/mica-core/Cargo.toml` 仅引入以下轻量、成熟 crate：
- `serde`（已有，`derive`）+ `serde_json`（JSON frontmatter 与 `extra` 动态字段）
- `serde_yml`（若不可用则选 `serde_yaml_ng`）
- `toml`（TOML frontmatter 解析）
- `pulldown-cmark`（Markdown CommonMark + GFM 扩展解析，启用 `ENABLE_TASKLISTS`、`ENABLE_TABLES`、`ENABLE_STRIKETHROUGH`，用 `into_offset_iter()` 获取精确字节 `Span`）
- `thiserror`（结构化错误 `MicaError`）

> 约束：M1 阶段 `mica-core` 不引入 `rusqlite`、`notify`、`tokio`、`tempfile` 等 IO/运行时依赖，保持 `parse` 与 `resolve` 纯内存、零 IO、毫秒级单测。

## 3. 模块组织（遵守 `<dir>/mod.rs` 与 ≤500 行规范）

```text
crates/mica-core/src/
├── lib.rs                 # crate 根导出（re-export 公共 API）
├── error.rs               # MicaError, Diagnostic, DiagnosticKind
├── model/
│   ├── mod.rs             # NoteId, Span, NoteTimestamps, ParsedNote
│   ├── frontmatter.rs     # FrontmatterFormat, Frontmatter
│   └── elements.rs        # Heading, TagOccurrence, LinkOccurrence, LinkKind, AssetRef, AssetKind, TaskItem, CodeBlock
├── parse/
│   ├── mod.rs             # parse_note(id, content, file_timestamps) 入口
│   ├── frontmatter.rs     # YAML / TOML / JSON 首行嗅探、解析、归一化与容错
│   ├── body.rs            # pulldown-cmark 正文事件遍历与元素提取
│   └── inline.rs          # 文本节点内的 [[wikilink]] 与 #tag 扫描（带精确字节 Span）
└── resolve/
    └── mod.rs             # LinkResolver, NoteRef, LinkResolution
```

## 4. 关键类型与公开 API 契约

### 4.1 标识、定位与诊断
```rust
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct NoteId(String);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Span {
    pub start: usize,
    pub end: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum DiagnosticKind {
    InvalidFrontmatter,
    UnclosedFrontmatter,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Diagnostic {
    pub kind: DiagnosticKind,
    pub message: String,
    pub span: Option<Span>,
}

#[derive(Debug, thiserror::Error)]
pub enum MicaError {
    #[error("invalid note id: {0}")]
    InvalidNoteId(String),
}
```
- `NoteId` 规范化规则：统一 `/` 分隔、去除前导 `./` 或 `/`、保留扩展名（如 `notes/rust.md`），提供 `as_str()`、`stem()`、`parent_dir()`、`normalized_key()`（大小写不敏感匹配键）。

### 4.2 Frontmatter
```rust
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum FrontmatterFormat {
    #[default]
    None,
    Yaml,
    Toml,
    Json,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Frontmatter {
    pub format: FrontmatterFormat,
    pub span: Option<Span>,
    pub title: Option<String>,
    pub tags: Vec<String>,
    pub aliases: Vec<String>,
    pub created: Option<String>,
    pub updated: Option<String>,
    pub extra: BTreeMap<String, serde_json::Value>,
}
```
- **首行嗅探规则**（按 `AGENTS.md`）：
  - 允许文件开头存在 UTF-8 BOM；
  - 首行 trim 后为 `---` → YAML，结束行为 `---` 或 `...`；
  - 首行 trim 后为 `+++` → TOML，结束行为 `+++`；
  - 首行 trim 后以 `{` 开头 → JSON，匹配配对闭合 `}`（忽略字符串内花括号）；
  - 未闭合或反序列化失败：不 panic，返回 `FrontmatterFormat::None` 并向 `diagnostics` 写入 `UnclosedFrontmatter` 或 `InvalidFrontmatter`。
- **宽容归一化**：
  - `tags` / `aliases`：支持字符串数组、逗号/空格分隔单字符串，自动去除前导 `#` 与首尾空白、去重保序。
  - 时间字段：`created`（兼容 `date`、`created_at`）、`updated`（兼容 `updated_at`、`modified`）。
  - 其余未识别键全部收入 `extra`。

### 4.3 正文元素与 `ParsedNote`
```rust
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum LinkKind {
    Wiki,
    Markdown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum AssetKind {
    MarkdownImage,
    WikiEmbed,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct NoteTimestamps {
    pub created: Option<String>,
    pub updated: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ParsedNote {
    pub id: NoteId,
    pub title: String,
    pub frontmatter: Frontmatter,
    pub timestamps: NoteTimestamps,
    pub headings: Vec<Heading>,
    pub tags: Vec<TagOccurrence>,
    pub links: Vec<LinkOccurrence>,
    pub assets: Vec<AssetRef>,
    pub tasks: Vec<TaskItem>,
    pub code_blocks: Vec<CodeBlock>,
    pub diagnostics: Vec<Diagnostic>,
}
```
- `Heading { level: u8, text: String, span: Span }`
- `TagOccurrence { tag: String, span: Span }`（支持嵌套 `#a/b/c` 与中文标签；去掉前导 `#`；严禁匹配代码块、行内代码、URL `#fragment`、Markdown 标题 `# Heading`）
- `LinkOccurrence { kind: LinkKind, raw_target: String, heading: Option<String>, alias: Option<String>, span: Span }`（`Markdown` 跳过 `http://`/`https://`/`mailto:`/`#local-anchor`）
- `AssetRef { kind: AssetKind, target: String, alt: Option<String>, span: Span }`
- `TaskItem { checked: bool, text: String, span: Span }`
- `CodeBlock { language: Option<String>, span: Span }`
- 入口函数：`pub fn parse_note(id: NoteId, content: &str, file_timestamps: Option<NoteTimestamps>) -> ParsedNote`

### 4.4 链接消歧（`resolve`）
```rust
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NoteRef {
    pub id: NoteId,
    pub title: String,
    pub aliases: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum LinkResolution {
    Resolved { target: NoteId, heading: Option<String> },
    Broken,
    Ambiguous { candidates: Vec<NoteId> },
}
```
消歧优先级（针对给定 `source: &NoteId` 与 `raw_target: &str`，全部大小写不敏感）：
1. **精确相对路径匹配**：将 `raw_target` 相对于 `source.parent_dir()`（或 vault 根）规范化（解析 `.`/`..`，自动补 `.md`），匹配已有 `NoteId`。
2. **全库唯一 stem 匹配**：对不含 `/` 的 `raw_target`（去 `.md` 后缀），在全库 stem 索引中查找；1 个 → `Resolved`，多个 → `Ambiguous(sorted_candidates)`。
3. **Aliases 匹配**：在全库 `aliases` 索引中查找；1 个 → `Resolved`，多个 → `Ambiguous(sorted_candidates)`。
4. **标题 Title 匹配**（兼容 `AGENTS.md` 与 `mica-cli`）：在全库 `title` 索引中查找；1 个 → `Resolved`，多个 → `Ambiguous(sorted_candidates)`。
5. 均未命中 → `Broken`。

## 5. 拆票计划（串行推进，一票一 worker）

| 票号 | 标题 | 范围 | 验收标准 |
| :--- | :--- | :--- | :--- |
| **M1-T1** | 核心模型、错误诊断与多格式 Frontmatter 解析 | `Cargo.toml`、`error.rs`、`model/*`、`parse/frontmatter.rs`、`parse/mod.rs`（最小导出，保留旧 `parse_note` 兼容或让 workspace 编译全绿） | YAML/TOML/JSON 首行嗅探、字段宽容归一化、`extra` 保留、坏 frontmatter 容错诊断全部单测通过；`./scripts/check` 与 `cargo test --workspace` 全绿 |
| **M1-T2** | `pulldown-cmark` 正文提取、`parse_note` 装配与 `mica-cli` 适配 | `parse/body.rs`、`parse/inline.rs`、`parse/mod.rs`、`lib.rs`、`crates/mica-cli/src/main.rs` 最小适配 | 标题回退链、大纲、嵌套 `#tag`、wikilink/md 链接、附件、任务、代码块语言与精确 `Span` 全部单测通过；`mica-cli` 最小适配；`./scripts/check` 与 `cargo test --workspace` 全绿 |
| **M1-T3** | 纯内存链接消歧器 `LinkResolver` | `resolve/mod.rs`、`lib.rs` | 路径/唯一 stem/alias/title 四级优先级、`Resolved`/`Broken`/`Ambiguous`、大小写不敏感、相对路径 `../` 与 `#heading` 锚点单测全绿；`./scripts/check` 与 `cargo test --workspace` 全绿 |
