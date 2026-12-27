# Web 还原度修复计划（2026-12-25）

> **现行口径（2026-12-27 更新）**：下文审计结论（含「Magic UI 20 项 0 完整、7 半成品、13 无」）是 2026-12-25 的历史快照，已被后续实现取代，不再代表完成度。现行状态：Magic UI 官方组件已 vendored 进 `crates/mica-web/src/components/ui/` 并实际接入——AnimatedList、AnimatedThemeToggler、BlurFade、BorderBeam、Confetti、Lens、MagicCard、NumberTicker、ProgressiveBlur、RippleButton、ScrollProgress、ShimmerButton（B 组动效票据的主体已落地）；编辑器已按 ADR 0018/0019 换成 Tiptap 块编辑，导航已按 ADR 0017/0020 落地。本文保留为历史计划，差距判断以当前代码与最新 review 为准。

流程：w-skills 主流程 to-spec -> to-tickets -> implement（并行）-> code-review。
审计结论：导航骨架已落地，差距在导航栈语义/旧定位残留/断点；Magic UI 20 项 0 完整、7 半成品、13 无；编辑器骨架/属性区/手柄/占位/选区菜单/嵌套与设计稿差距大。

## Tickets（一个问题一个任务）
A 导航：A1 文件钻取进栈+滚动恢复+去重；A2 底部空间/断点统一767/顶栏收敛；A3 搜索返回不弹键盘+scope保留+单滚动；A4 跨断点搜索转换+头像菜单高亮计数。
B 动效：B1 地基(easing/blur-fade/act-in/reduced-motion)+Segmented滑块+Tooltip+NumberTicker；B2 Ripple/Shimmer/BorderBeam/MagicCard聚光/switch/slider/keycap；B3 BlurFade视图/AnimatedList/FileTree高度/ProgressiveBlur/ScrollProgress/Highlighter擦入；B4 主题圆形扩散/Lens/Confetti。
C 编辑器样式：C1 骨架封面出血/图标压封面/标题换行/去常驻工具栏；C2 属性区148网格四行/去内部字段；C3 手柄不压字+右栏断点bug；C4 标题字号间距/段落节奏/引用/分割线；C5 代码头/表格/Callout/行内配色/右栏分段。
D 编辑器交互：D1 文末常驻输入行+空块占位；D2 选区菜单Simple接入补齐动作动画翻转；D3 列表嵌套层级+自定义任务框；D4 标题聚焦工具栏+移动字号缩放。

验收：每 ticket 单独 commit，typecheck 通过，cargo test 不回退，reduced-motion 尊重，不改设计稿 HTML。
