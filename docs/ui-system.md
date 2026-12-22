# UI 系统

应用只加载 `public/ui/index.css`。该入口也供浏览器组件测试和 `/ui/showcase.html` 示例页使用。新增样式按职责进入模块，不在入口或其他模块末尾追加跨功能补丁。

## 颜色

`ui/palette.css` 保存原始色板，`ui/colors.css` 定义浅色、深色的语义角色。现有纸张主题保持原有配色；组件通过角色取色。

| 角色 | 用途 |
| --- | --- |
| `--bg` / `--panel` / `--panel2` | 页面、面板、次级表面 |
| `--text` / `--muted` / `--hint-text` | 正文、次要信息、输入提示 |
| `--green` / `--green-dark` | 主题强调与强调交互 |
| `--surface-row-hover` / `--surface-selected` / `--text-selected` | 导航悬停与选中 |
| `--surface-primary` / `--text-primary-action` | 主按钮 |
| `--surface-action-hover` / `--border-action-hover` | 次要按钮交互 |
| `--success-*` / `--warning-*` / `--danger-*` | 跨页面状态含义 |
| `--attachment-link` / `--user-accent` | 附件与用户消息标识 |
| `--hover-*` | 文本提示和附件预览的表面、文字、边框、阴影 |
| `--model-selected*` / `--model-current` | 模型选择状态 |
| `--composer-tint` | 输入框的主题色混合比例 |

新增颜色先复用语义角色。确有独立含义时，在 `colors.css` 同时定义浅、深色；原始值只进入色板/颜色文件。结构层保留已有细节色的色板引用；更改这些细节时，应将其提升为有明确用途的语义角色，不再直接写色值。图片、品牌标识滤镜仍由组件负责。

## 尺寸与布局

`ui/sizes.css` 集中管理字体、间距、圆角、控件/图标尺寸、侧栏与预览尺寸、动效和叠放层级。字号单位保持 px，维持控制台的现有密度；不把原本独立的字体、控件高度和间距强行绑定为同一比例。

- 字号：`--font-size-12` 等；`--sans` / `--mono` / `--paper-serif` 管理字体族。
- 间距：`--space-2/4/6/8/10/12/16/20/24/32/40/48/64`。
- 控件：`--control-size-sm/md/lg`；图标：`--icon-size-sm/md/provider`。
- 几何：`--sidebar-profiles`、`--sidebar-sessions`、`--rail-profiles`、`--rail-sessions`、`--preview-width`、`--preview-image-height`、`--tooltip-max-width`。
- 层级：`--layer-guide/queue/popover/chrome/fullscreen/dialog/history-preview/toast/composer-menu/confirmation/select/drag/tooltip`。相同数值在不同叠放上下文中仍需结合父级判断。
- JS 需要参与定位时，通过 `ui/metrics.js` 读取 CSS token。hover 定位与 CSS 共用间距值。

`ui/layout.css` 负责应用外壳、双侧栏、折叠、全屏和响应式。媒体查询保留固定断点，因为原生 CSS 的媒体查询不能读取运行时 CSS 变量。特殊几何（如原子附件的基线微调）仍属于对应组件，不应变成全局密度值。

覆盖规则与被覆盖的元素放在同一文件。不设置“最后加载”的修正样式表。

`ui/primitives.css` 提供低优先级布局块：`ui-row` 水平居中、`ui-cluster` 自动换行、`ui-stack` 纵向排列、`ui-grid` 自适应网格、`ui-fill` 剩余空间、`ui-scroll` 独立滚动、`ui-truncate` 单行省略、`ui-surface` 通用面板。优先用于真正重复的组合；有专属交互的布局保留语义类名。

## 常用块与模块

- `controls.css`：按钮、图标、选择器、开关、状态、toast；保持原生键盘和禁用行为。
- `navigation.css` / `features/navigation/profile-row.js`：配置/会话行、提供商图标、文字块、拖拽手柄；迁移目标也复用相同图标与文字块。组件只渲染，操作与持久化由调用方管理。
- `dialogs.css` / `history.css`：弹窗、表单、创建模板与历史浏览。
- `settings.css`：账号、代理、运行时与目录管理。
- `transcript.css` / `composer.css` / `queue.css`：消息、输入框、任务队列。
- `commands.css` / `models.css`：命令与模型选择。
- `attachments.css` / `hover.css`：原子附件与全局提示/预览。
- `foundation.css` / `motion.css` / `start.css`：页面基础、动画定义、无会话时的初始页。

级联顺序固定为 `structure → paper → semantics → start`：结构、纸张主题、语义状态、无会话初始页。组件横向拆分后，主题和状态仍通过层级覆盖，不靠不断提高选择器权重。根 token 不属于这些组件层。功能样式必须放入对应层；示例页自身的展示布局独立于应用。

桌面标题栏在 Electron Shadow DOM 内，保留样式未加载时的回退；已加载时继承同一组主题变量。

## 毛玻璃下的叠加框

透明窗口里，`backdrop-filter` 只在原内容上盖一层模糊副本，遮不住底下的文字；半透明底色每叠一层，系统亚克力就少透出一分。因此窗口只有 `.app-shell` 一层底色，`public/ui/glass.js` 在叠加框打开期间把它下面的内容按框的形状裁掉，框自身只用 `--glass-sheet` 着色（浅色主题提亮，深色主题压暗）。新增弹窗、菜单或悬停框时，把选择器加进该文件的 `OVERLAYS`，不要单独写透明度或 `backdrop-filter`；未登记的框保持实色。输入框是部分菜单的祖先，不能整体裁剪，底色放在 `::before` 上单独裁。

## 验证与打包

`test/ui-system.mjs` 检查入口、依赖、括号配对和颜色边界；`test/browser/ui-system.mjs` 验证主题、共享尺寸传播、布局块和组件示例。现有浏览器测试覆盖 hover、附件、撤销、拖拽、回复动态行等交互。重构额外对比了浅/深色、390/800/1280 宽度下的主界面、折叠侧栏与配置弹窗的实际计算样式。

桌面构建递归复制 `public/`，新模块与示例页自动随包进入，不维护第二份样式白名单。
