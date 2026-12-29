# Mica 模板功能实现方案（core / CLI / API）

> **现行口径（2026-12-27 更新）**：模板固定在隐藏的 `.mica/templates/` 目录（`templates.directory` 不可配置），不进索引/图谱/审计/文件树；`{{weekday}}` 文本语言取库语言 `locale`，不取界面语言。详见 ADR-0012 与 `GLOSSARY.md`。

> 2026-12-25 定稿。原则：模板是文件、变量是替换不是编程、管理即目录。

## 1. 存储

- 模板是普通 Markdown 文件，放在 `.mica/templates/` 目录（固定，不可配置）。
- 无特殊格式：frontmatter（title/tags/aliases/icon）+ 正文，与普通笔记同构；外部编辑器与 Agent 可直接读写。
- 模板文件不进搜索索引、不进图谱、不算孤儿；`.mica/` 永远隐藏，模板不出现在文件树。
- 模板的 `created`/`updated` 不复制到新笔记；新笔记自动生成。

## 2. 变量（创建时替换）

语法 `{{name}}`，可选参数 `{{name:arg}}`。未知变量原样保留，不报错。

### 时间类（按库时区/本地时区）
| 变量 | 含义 | 示例 |
|---|---|---|
| `{{date}}` | 日期 | 2026-12-25 |
| `{{time}}` | 时间 | 14:30 |
| `{{datetime}}` | 日期时间 | 2026-12-25 14:30 |
| `{{weekday}}` | 星期 | 星期五 / Friday（随库语言 `locale`） |
| `{{week}}` | ISO 周数 | 52 |
| `{{date:YYYY-MM-DD}}` | 自定义格式（chrono strftime 子集） | 2026-12-25 |
| `{{date:+1d}}` / `{{date:-1w}}` | 偏移：`[+-]N[dwm y]`，可与格式组合 `{{date:+1d:YYYY/MM/DD}}` | 明天/上周 |

### 笔记类
| 变量 | 含义 |
|---|---|
| `{{title}}` | 新笔记标题（用户输入或模板标题格式生成） |
| `{{filename}}` | 新笔记文件名（不含扩展名） |
| `{{folder}}` | 目标目录（相对库根，根目录为空串） |

### 交互类
| 变量 | 含义 |
|---|---|
| `{{cursor}}` | 创建后光标落点标记；替换为空串，API 返回 `cursor_offset`（字符偏移），Web 打开后定位。模板中只取第一个，其余删除。 |
| `{{clipboard}}` | 剪贴板文本。仅 Web 端可提供：创建请求带 `clipboard` 字段传入；CLI 本地模式读系统剪贴板（可选 feature）；远程/Agent 调用未提供时替换为空串。 |

### 明确不做
条件、循环、随机、JS/脚本表达式、文件包含。需要这些请用 Agent 经 CLI 生成。

## 3. 标题生成

- 模板 frontmatter 可带 `title_format`（如 `会议纪要 · {{date}}`），变量同上。
- 创建流程：选模板 → 若有 title_format 先生成标题填入输入框（可改）→ 确认创建。
- 无 title_format 时标题留空由用户输入；文件名按现有命名规则由标题生成、创建时定死。

## 4. frontmatter 合并

- 复制模板的 `tags`、`aliases`、`icon`、自定义字段到新笔记。
- `title` 用最终标题；`created`/`updated` 新生成（ISO 8601 UTC）。
- 模板的 `title_format` 不复制。

## 5. core API（Rust）

```rust
pub struct TemplateInfo { name: String, path: PathBuf, title_format: Option<String>, tags: Vec<String>, icon: Option<String> }
pub fn list_templates(vault: &Vault) -> Result<Vec<TemplateInfo>>;
pub fn render_template(vault: &Vault, template: &str, ctx: &TemplateContext) -> Result<RenderedNote>;
// RenderedNote { title, frontmatter, body, cursor_offset: Option<usize> }
pub struct TemplateContext { title: Option<String>, folder: String, clipboard: Option<String>, now: DateTime<Local>, locale: Locale }
```

- 变量替换为纯函数，可单测；`now` 注入便于测试。
- 创建走现有 create 通道：render 后与空白创建同一写路径（含重名处理、索引更新、watcher）。

## 6. CLI / HTTP API（一一对应）

- `mica template list [--json]`
- `mica template show <name>`
- `mica create --template <name> [--title <t>] [--folder <dir>]`（无 --template 即空白）
- `GET /api/templates`、`GET /api/templates/{name}`
- `POST /api/notes` 增加可选字段 `template`、`clipboard`；响应增加 `cursor_offset`。
- 存为模板：`mica template save <note-path> --name <name>` / `POST /api/templates {from_note, name}`，复制文件到 `.mica/templates/` 并去掉 created/updated。
- 删除模板即删文件，走回收站。

## 7. Web 交互（已在设计稿）

- 主导航「模板管理」：列表、搜索、预览、新建/编辑（左右分栏编辑+实时预览、变量插入面板分组）、复制、删除（两段确认）。
- 新建笔记先选模板：空白默认选中，右侧预览生成标题/标签/正文；文件树新建与命令面板新建一致。
- 笔记更多菜单「存为模板」。

## 8. 验收

- 每个变量有单测（含格式、偏移、未知变量保留、cursor 偏移、clipboard 缺失）。
- 模板创建与空白创建写路径一致；重名、目标目录不存在等错误与现有 create 相同。
- CLI/API 同参数同 JSON；远程模式 `--server` 可用。
