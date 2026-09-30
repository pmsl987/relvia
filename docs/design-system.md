# 设计系统（design-system）

> 样式的唯一事实来源是 `frontend/src/style.css` 的 token 定义；本文记录规则与组件约定。组件的活参照在 `#/dev/ui`（UI Catalog 路由）。

## 冻结清单（变更需过 review）

以下为已定案的设计语言，修改任一项须同步更新本清单并全量检索同项：

| 冻结项 | 值 |
|---|---|
| 密度阶梯 | 界面 chrome 文本 10/11px；数据表格行 28px、单元格 mono 11px；表单输入 text-sm；正文 13–14px 仅欢迎页/文档 |
| 侧栏宽度 | 默认 240px，可拖拽调整（持久化），最窄 180 最宽 400 |
| 图标体系 | Lucide；树与行内 `size-3`；徽章内 `size-2.5` |
| PK / FK 标记 | Badge：PK=primary + key-round 图标；FK=info + git-branch 图标（FK 悬停显示引用指向） |
| 过滤 chips（M1.6） | h-5、px-1.5、rounded-sm、bg-primary/10 + border-primary/30、mono text-xs；点击编辑、点 x 删除 |
| 间距节奏 | 区块 padding p-1.5–p-2；行内 gap-1；控件内 px-2 |
| 硬编码色 | 禁止（见原则 1）；lint 类序 + review 双拦 |
| 圆角 | 控件 rounded-md、小标记 rounded、弹窗 rounded-lg |
| 文本选择 | 全局禁用（），数据区显式豁免（），输入框自动豁免 |
| 滚动条 | 桌面细滚动条（`scrollbar-width: thin` + WebKit 自绘），禁用浏览器默认粗滚动条 |
| 键盘约定 | Esc=取消/关闭；Enter=确认/执行；表格内快捷键随 M1.6 定 |
| 激活即搜索 | 树/列表类视图**不设常驻搜索框**（Navicat 惯例）：视图获得焦点后直接敲字符触发过滤，输入中仅显示左下角临时指示条，Esc/清空即消失。首用于库表树，后续表格内查找同范式 |
| 主区结构 | 二叉 pane 树（D14）：tab 内容组件禁止假设独占主区，尺寸自适应是组件契约 |

## 工程约束

- `npm run lint`（ESLint flat + vue 规则，--fix 模式）、`npm run format`（Prettier + tailwind 类序插件，`tailwindStylesheet` 指向 token 文件）——提交前两者必须通过
- 组件命名多词（`UiButton` 等），新原语进 `components/ui/` 并登记到 `#/dev/ui` 目录页
- 新界面先在 `#/dev/ui` 对照既有原语，缺变体改原语、不加一次性样式
- **禁用原生 `<select>`**：一律用 `UiSelect` 自绘弹层——原生 select 弹层是 OS 级窗口，webview 壳（Wails/WebView2）下不可靠；同理避免原生 date picker 等 OS 弹层控件
- **SVG/X6 属性内禁止裸写 CSS 变量**：`var(--x)` 在 SVG presentation attribute 中不参与 CSS 表达式解析（隐形渲染事故三连：连线/鸦爪/端口圆点）——一律先经 `tokenColor()` 解析为实色
- **视口相关尺寸必须响应式钳制**：固定像素宽上限配 `min(Xpx, 92vw)`；持久化宽度在渲染时钳制（不污染保存值），resize 实时重算——布局机制（侧栏/拖拽器/主区）归 App 壳唯一所有者，视图只排主区内部
- **可交互元素必须带 `cursor-pointer`**：WebView2 从窗口 resize 边框移回内容区不重设光标（上游已知，见 WebView2Feedback #5017 系列）。已解决：App.vue 在 mousemove 上交替 `default`/`auto` 关键字强制引擎重推光标——**此机制勿删**；跨边界事件（mouseenter）不可靠，勿改回事件驱动

## 原则

## 原则

1. **禁止硬编码颜色**：组件只用语义 token（`bg-background`、`text-muted-foreground`…），不写十六进制值。这是亮暗双主题成立的前提。
2. **数据用等宽、界面用无衬线**：库表名、数字、SQL、代码类内容 `font-mono`；按钮、导航、表单标签用默认 sans。
3. **紧凑密度**：工具型产品，行高与小内距优先；正文级留白只出现在欢迎页与文档。
4. **交互态全覆盖**：每个可交互元素必须有 hover 态；选中态用 `bg-accent`；破坏性操作用 `text-error` 系。

## Token 分层

| 层 | 例子 | 用途 |
|---|---|---|
| 语义色 | `background / foreground / card / primary / muted / border / input / ring` | 全部界面配色，`.dark` 类整体切换 |
| 状态色 | `success / warning / error / info` | 结果反馈、连通状态、校验 |
| 字体 | `font-sans / font-mono` | 界面 / 数据 |
| 圆角 | `radius-sm(4) / md(8) / lg(16)` | 控件 / 卡片 / 弹窗 |
| 阴影 | `shadow-1 / 2 / 3` | 静态卡片 / 弹层 / 模态 |
| 语法色 | `--json-string / number / boolean` | 值渲染器（JSON 树等） |

## 基础组件（`components/ui/`）

| 组件 | 变体 | 说明 |
|---|---|---|
| `Button` | `primary / default / ghost / danger` × `sm / md` | 唯一按钮入口；行内文字操作用 `ghost sm` |
| `Input` | `mono` 可选 | 文本输入；表单字段可为数字初始值，编辑期按文本处理 |
| `Select` | — | 原生 select 的统一样式 |
| `Dialog` | — | 模态外壳：遮罩 + 卡片 + 标题；内容由调用方填充 |
| `Badge` | `primary / muted / info` | 行内标记（如 `PK`） |

新增变体先改这里，不在业务组件里写一次性样式串。

## 布局骨架

```
┌──────────────────────────────────────────┐
│ header（h-10）：标题 + 导航 + 主题/语言     │
├──────────┬───────────────────────────────┤
│ aside    │ main                          │
│ (w-64)   │  工作区：欢迎页 / 功能视图 /    │
│ 库表树    │  （后续：标签页 + 过滤条 + 表格）│
├──────────┴───────────────────────────────┤
│ status bar（h-6）：状态 + 版本             │
└──────────────────────────────────────────┘
```

- 高度策略：`h-screen` 三段式（header/body/footer），body 内 `min-h-0` 让滚动只发生在自己的区域。
- 数据表格（即将落地）的密度规范：行高 28px、等宽 11–12px、表头 `bg-muted/50`、斑马纹可选、NULL 以斜体灰呈现。

## 暗色模式规则

- 切换机制：`<html>` 上的 `.dark` 类，token 整体覆盖，组件零感知。
- 所有高亮、徽章、阴影必须在暗色下可辨识——新增 token 时同时给出 `.dark` 值（语法色是现成范例）。
