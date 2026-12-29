# Mica

**Mica** 是用户的个人 Markdown 知识库：**纯 Markdown 文件夹是唯一真相源**，一个 Rust 库解析元数据（标签、日期、正反向链接），一个 CLI 做管理，CLI 内置一个 React Web 面板（单二进制）。

## 数据格式约定

- 笔记是纯 `.md`，任何功能都不能让数据离开文件夹；不引入数据库作为真相源
- frontmatter：主 YAML（`---`），可选 TOML（`+++`，Hugo/Zola），JSON（`{...}`）低频可选；按首行分隔符嗅探
- 值类型宽容归一化：`tags` 可能是数组 / 逗号字符串 / 多行列表 → 统一 `Vec<String>`；`date` 统一 ISO 字符串
- 元数据记 `frontmatter_format: yaml|toml|json`，**写回时保持原格式**；无 frontmatter 的文件按无元数据处理（标题取 H1，标签只从内联 `#tag` 来）
- 内联 `#tag` 不能把 `# 标题`、代码块里的 `#` 当标签
- 链接：`[[note]]`、`[[note|alias]]`、相对 Markdown 链接 `[x](note.md)`；按文件名 stem / 标题 / 相对路径匹配，大小写不敏感
- 全库索引忽略 `.git`、`node_modules`、`target`、隐藏目录

## 其它约定

- 命名统一：包名 `mica-core` / `mica-cli` / `mica-web`，二进制 `mica`，不要 `mica2`/`mica-v2` 这类数字拼接
- 技术选型（已定）：后端 axum；前端 React + TypeScript + Tailwind v4 + shadcn/ui，Vite 静态 SPA（不用 Next.js），`rust-embed` 内嵌进 CLI 单二进制
- license MIT
- 代码注释/文档英文，和用户沟通用中文
- 改动系统/安装新工具前先问；不要手改用户配置文件
- UI 组件优先级：Magic UI > shadcn/ui > 自己写（仅当前两者都覆盖不到时自写，并写明原因）；交互需要有动效（hover、开合、过渡等），静止状态保持朴素
- Tiptap 编辑器结构：元素目录 `crates/mica-web/src/components/tiptap/elements/<name>/` 最多四类文件——`index.ts`（ElementDefinition，纯 TS 无 JSX）、`schema.ts`(x)（Tiptap 层：schema/解析/序列化/输入规则/插件，无 JSX）、`model.ts`（纯逻辑，可选）、`ui.tsx`（唯一 UI，可选）；跨元素框架放 `element-framework/`（registry/actions/click/helpers/inventory/ui/overlay），跨元素插件 `completionExtension.tsx`、`readOnlyGuard.ts` 在 `tiptap/` 根目录；官方包有导出就用官方扩展（可 `extend` 修补），官方没有才自写节点；显示与元素定义始终自有

## Agent skills

### Issue tracker

Issue 与 spec 以 Markdown 文件存放在本仓库 `.scratch/<feature>/` 下。See `docs/agents/issue-tracker.md`.

### Triage labels

五个规范分诊角色使用默认标签字符串（与角色名一致）。See `docs/agents/triage-labels.md`.

### Domain docs

单上下文布局：根目录 `GLOSSARY.md` 加 `docs/adr/`。See `docs/agents/domain.md`.

## Lint 与文件长度

- **两档 Clippy 策略**：根 `Cargo.toml` 的 `[workspace.lints.clippy]` 定义规则，各 crate 在 `Cargo.toml` 末尾继承 `[lints] workspace = true`，复杂度/长度等阈值在 `clippy.toml`。
  - **deny 档（10 条，合并门禁）**：`unwrap_used`、`expect_used`、`panic`、`todo`、`unimplemented`、`dbg_macro`、`print_stdout`、`print_stderr`、`lossy_float_literal`、`rest_pat_in_fully_bound_structs`。生产代码不允许放宽；纯库不允许放宽。CLI 入口因需向终端输出可在 crate 顶部带英文原因注释 `#![allow(clippy::print_stdout, clippy::print_stderr)]`；测试代码统一用 `#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]`；确有不可达不变式时仅允许带英文原因注释的定点 `#[allow(...)]`。
  - **warn 档（7 条，提示性质）**：`cognitive_complexity`、`too_many_lines`、`too_many_arguments`、`type_complexity`、`struct_excessive_bools`、`similar_names`、`shadow_unrelated`。`./scripts/check` 用 `-A` 抑制它们以保持门禁确定性；裸跑 `cargo clippy --workspace --all-targets` 仍可见。
- **文件形态硬限**（`scripts/check-file-policy` 强制）：
  - `crates/` 下生产 `.rs`：最多 500 行（软目标约 300 行，仅约定、不强制）；纯测试 `.rs`（`*/tests/*`、`*/tests.rs`、`*_tests.rs`）：最多 1000 行。
  - 单行宽度硬限 120 字符（`rustfmt.toml` 推荐宽度 100）。
  - 禁止 `_[0-9]+.rs` 数字后缀模块（如 `foo_2.rs`），按语义命名。
  - 三份只许收缩的基线文件：`scripts/file-length-baseline.txt`、`scripts/line-width-baseline.txt`、`scripts/numbered-module-baseline.txt`；超出基线或新超限失败，低于基线或条目对应文件已删时输出 `NOTE:`，应及时收紧基线。
- **门禁入口**：`./scripts/check`（文件形态检查 + 自测 + `cargo fmt --check` + clippy）；文件形态自测 `./scripts/test-file-policy`；可选安装 pre-commit 钩子 `./scripts/install-pre-commit.sh`（安装 `.githooks/pre-commit` 到 git hooks 目录）。
