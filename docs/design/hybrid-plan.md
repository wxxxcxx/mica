# 混合编辑 + 三条职责 实现计划（逐批，批间停等 review）

> **现行口径（2026-12-27 更新）**：本文的混合编辑方案（结构块点击进原文）已被 ADR 0018（Notion 式块编辑）与 ADR 0019（Tiptap 实现、整篇 Markdown 重序列化、守卫进源码模式）取代，旧编辑器已于 2026-12-25 移除；文中的 `.mica.toml`、`inbox/`、`assets/`、`templates/` 口径已被 ADR 0012 取代——现行布局为 `.mica/config.toml`、`.mica/templates/`，收件箱与附件为库根可见目录 `Inbox/`、`Assets/`（可配置），旧布局在打开库时自动迁移。本文保留为历史计划。

依据：docs/design/ui-design.html（最新设计稿）、mica-editor-hybrid-design.md、mica-responsibility-audit.md。
已定决策（勿重议）：
- 块切分与组件渲染归 Web（remark 行级映射），core 只提供原文片段 CAS 写回，不加块模型。
- 库时区/locale 进 core .mica.toml 定语义（模板 {{date}}/{{weekday}}、inbox 命名、按日分组）；显示时区转换归调用方（CLI 系统时区、Web 设置），core 返回 UTC 原始值。
- 状态判据：内容进 frontmatter（收藏保留）、库结构进 .mica.toml（文件夹图标从 .mica/folder-icons.toml 迁入，随 Git/库迁移）、人的偏好留客户端 localStorage（不做 serve 存储）、凭据 env/命令行不落盘。
- 自动提交下沉 core 写后钩子，CLI 与 Web/serve 共用；CLI 一次性命令写入后也要进版本历史（立即提交或登记待提交由 serve 拾取，二选一写明理由），副作用两通道一致。
- 简单块（段落/标题/列表/任务/引用）所见即所得；结构块（表格/代码/Mermaid/公式/Callout）点击进 Markdown 原文编辑，失焦/Esc 回渲染；表格 Tab 跳格；斜杠插入结构块直接进原文光标首填位；全文原文模式（命令面板/快捷键）；移动端原文全宽+键盘上方符号工具条（| - ``` $ 等）；撤销以块编辑会话合并；粘贴多行解析、结构块内保持原文。

## 批次
F0 docs：提交同步的设计稿三文件 + 本计划。
F1 core 职责三条：库时区/locale 配置项（.mica.toml，面板可编辑、env 可覆盖、来源标注，secret 拒绝误写）、模板/inbox 用库时区、CLI/Web 显示转换；文件夹图标迁 .mica.toml（读旧文件迁移、随文件夹移动/重命名同步、API/CLI 一致）；自动提交 core 写后钩子。加单元测试。
F2 Web 混合编辑桌面：remark 块切分行级映射、结构块原文编辑（等宽/高亮）、失焦/Esc 回渲染、表格 Tab 跳格、斜杠插入进原文、全文原文模式、撤销会话合并、粘贴规则。简单块行为不回退（列表回车/空项退出/删行、Markdown 快捷输入、斜杠、双链补全保留）。
F3 移动端+收尾：原文全宽、符号工具条、点块选中/再点编辑与结构块衔接、双语文案、README/规格更新、无「即将推出」假标注。

每批：实现+测试（cargo test --workspace、bun run typecheck/build 如适用）+commit（不 push），然后停下汇报改动与测试结果，等 review 通过再下一批。有问题按 review 意见修复同批。
