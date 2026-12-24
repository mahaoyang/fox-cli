# 模块边界

主入口保留应用组装、共享状态和操作编排。拆分按职责进行，避免为每个小函数增加一层转发。

## 前端

- `features/conversation/transcript-renderer.js` 按会话维护消息节点，切换会话或加载历史时保存展开状态。`step-groups.js` 排列工具与思考步骤，处理安静模式。
- `features/conversation/transcript-update.js` 在流式更新时复用同一消息的折叠标题与未改变的正文节点，工具输出通过文本节点更新。`transcript-viewport.js` 统一管理阅读位置、跟随底部和尺寸变化。
- `features/conversation/background-tasks.js` 管理后台任务列表和按钮的单击、双击及取消。入口通过 `app.js` 接收 `prompting.js` 的插入回调。
- `features/conversation/transcript-copy.js` 根据选区和安静模式提取正文。`features/composer/prompt-clipboard.js` 处理附件标记和剪贴板格式。

- `public/app.js` 组装控制器、注入跨功能回调并启动界面。
- `features/session/view.js` 同步当前会话与输入区展示，`capabilities.js` 根据初始化信息和当前原生会话更新命令及模型选项。会话切换和重试共用 `loading.js` 的加载流程。
- `features/profiles/focus-events.js` 独立管理账号面板焦点、登录提示与事件订阅。目录展示和打开操作都读取面板聚焦的账号。
- `features/composer/work-status.js` 按工作状态键更新保存反馈，后台会话的迟到结果不会覆盖当前输入区。
- `features/profiles/`、`features/history/`、`features/models/`：账户配置、历史生命周期和模型选择控制器。
- `features/composer/prompting.js`：提交消息、手动压缩和排队意图。自动压缩由服务端 `application/queues/controller.mjs` 在回复结束后判定，缺少用量时等待更新。
- `features/composer/compaction-gauge.js`：上下文圆环的压缩中与完成状态，由 `renderUsage` 同步；动画在 `ui/composer.css`。
- `features/composer/prompt-request.js` 按账号、会话和请求 ID 跟踪异步回复。优先接收任务事件，断流或丢失回执时按原 ID 查询，避免重复提交。
- `features/composer/queue-view.js`：队列展示、编辑及折叠，位于对话末尾并随消息滚动，按 FIFO 展示和拖动排序，不消费任务、不决定工作区布局。
- `features/navigation/chat-splitter.js`：分栏拖动、比例持久化和可见面板的最小空间约束；`ui/flow.css` 负责左侧 Bento 布局及队列单列宽度，`ui/queue.css` 负责队列内部样式。
- `core/queue-client.js`：保存编辑缓冲、提交队列意图，接收服务端快照。
- `shared/policies/`：提供商目录、设置、模型、上下文、附件、路径、代理解析、消息折叠及命令纯规则；服务端不得依赖 public。
- `shared/contracts/errors.js`：应用错误类别及响应状态。
- `shared/policies/config-options.js`：ACP 分组选项解析、模型选项标准化。真实模型目录统一排除模拟模型；模拟会话本身仍可显示模拟模型。
- `features/settings/template-models.js`：从真实配置、缓存和在线目录汇总创建模板的模型，不为查询启动 CLI。
- `shared/policies/reasoning.js`：思维深度名称与 CLI 实际支持选项。
- `features/navigation/session-transfer.js`：迁移目标选择弹窗；释放连接、迁移与切换会话由主入口编排。
- `core/view-scope.js`：视图版本与请求通道；导航后旧请求失效，同一通道只接受最新结果。
- `core/session-activity.js`：按配置和会话保存运行状态；当前界面只映射对应状态。
- `core/profile-state.js`：合并配置快照，保留事件订阅持有的对象和本地选中的会话。
- `features/conversation/conversation-view.js`：会话消息渲染、历史回放和滚动加载；消息数据与 CLI 操作仍由主入口管理。
- `features/conversation/transcript.js`、`shared/policies/history-preview.js`：共用消息显示与历史预览转换。
- `core/resource-state.js`、`chat-storage.js`：按会话保存草稿与队列，关联分支共享保存顺序。
- `features/history/snapshot.js` 协调选择会话和重连期间的快照、服务端换代及增量消息。

### 可选组件

- `public/components/index.js` 加载可选组件，向应用提供回调和视图接口。核心功能通过组装时注入的接口接入。
- `public/components/cloud-tools/cloud-tool-settings.js` 依注册次序挂载第三方设置。通用凭据表单由 `credential-settings.js` 的字段声明生成，独立面板实现 `mount({ id, $, section, transfers })`。配置包只处理成功登记的服务。
- `public/ui/component-slots.js` 提供通用 DOM 插槽及样式加载。频道管理和频道会话挂载共用一个组件入口。
- `public/components/channels/channels.js` 管理频道窗口、状态刷新和授权轮询。`channel-card.js` 根据快照生成卡片，`channel-proxy.js` 处理代理表单、节点导入和保存，`channel-voice.js` 管理音色表单、模型选项和试听资源。归档或清理时同步释放该频道的面板状态。
- [频道同步与写入边界](channel-sync.md) 记录触发时机、缓存范围、编辑冲突和上传结果处理。
- `public/components/session-panels/` 负责故事板、框图和 Fox Live 的前端实现。面板使用 `workspace-panels` 插槽，队列由核心布局和队列控制器管理。
- `public/components/account-usage/` 持有额度快照。模型价格组件通过注册入口取得可选的额度读取函数。额度组件关闭时，价格组件仍可使用参考价格。

## 后端

- `server/application/sessions/handoff.mjs` 负责交接去重和首次交接的摘要范围。`transfer-summary.mjs` 识别压缩边界并按完整段落截取摘要。`transfer-context.mjs` 分配上下文预算，交接时优先保留近期对话。

- `server.mjs` 启动后端，`server/bootstrap/` 组装端口、用例、传输与组件。
- `server/bootstrap/components.mjs` 一次注册工具并组装可用状态、路由、设置和环境扩展。视频工程的相对路径由 `server/infrastructure/tools/episode-path.mjs` 解析，文件管理器只调用注入的解析函数。
- `server/application/tasks/session-execution.mjs` 组装会话执行器和原生续跑跟踪器，发布任务状态、唤醒队列并处理会话替换前的定向停止。
- `server/transport/`：账户、会话、任务和应用四组路由，保持原 HTTP 接口兼容。
- `server/application/sessions/create.mjs`：创建及 /clear 用例，捕获明确目标会话。
- `server/domain/queue.mjs` 管理队列编辑、合批、消费记录、重启恢复和任务查询。跨端合并规则沿用 `shared/policies/queue.js`。
- `server/application/queues/controller.mjs` 持有每个会话的调度状态，负责派发前的持久化、插话、自动压缩和状态发布。`executor.mjs` 应用待生效的模型选项，调用任务服务执行单条或合批命令。
- `server/application/tasks/`：回复、模型、压缩用例，统一 SessionRunner 及服务端队列。
- `server/application/connections/runtime.mjs`：CLI 启动、发现和恢复的共用流程，每种客户端的启动步骤在同目录 `start-*.mjs`，Kiro 初始化与模型读取在 `kiro.mjs`。进程复用策略见下文的多会话运行与保活。
- `server/infrastructure/processes/resources.mjs`：账户资源租约、订阅保活、回收去重与释放前复查。
- `server/infrastructure/network/proxy-diagnostics.mjs`：代理日志分类、计数与有界诊断记录。
- `server/infrastructure/logging/runtime.mjs`：异步批量写入 ACP 与 sing-box stderr、进程生命周期和 ACP 请求错误到 `DATA/logs/fox-runtime.log`；单文件 2 MiB，最多保留 3 个旧文件，按最旧优先的 FIFO 顺序清理，并过滤常见凭据格式。
- `server/application/network/proxy-manager.mjs`：代理配置校验、sing-box 进程启动及环境注入。
- `server/infrastructure/network/proxy.mjs`：代理 URI 解析与端口探测，不管理应用状态。
- `server/infrastructure/providers/`、`server/bootstrap/acp.mjs`：CLI 协议适配与传输。Claude 适配器拆为连接（`claude.mjs`）、单轮执行（`claude-turn.mjs`）、模型目录（`claude-models.mjs`）、记录文件（`claude-files.mjs`）；运行时安装拆为版本查找、下载、解包（`runtime-*.mjs`）和 `runtimes.mjs`。
- `server/infrastructure/components/`：可选组件，彼此不引用。安装包环境、配置读写、技能发布等公用部分在 `components/shared/`。
- `server/transport/channels.mjs`：频道路由，备份导入导出和评论在 `channel-bundle.mjs`、`channel-comments.mjs`。
- `server/domain/creation-settings.mjs`：创建时复制设置，启动时规范化 CLI 模板与账号设置；读取局部设置不级联父级。
- `server/application/sessions/lifecycle.mjs`、`server/application/sessions/transfer-actions.mjs`：会话归档、删除、垃圾回收与迁移。

旧数据迁移代码不等同于无效代码：保留仍被旧配置使用的读取兼容，清理重复实现。新增模块随目录一起进入桌面后端打包，不单独维护文件白名单。

## 检查

`npm test` 运行冒烟测试，`npm run test:full` 自动发现 `test/` 顶层测试。真实 CLI 升级协议检查使用 `npm run test:cli`，`npm run test:browser` 保留现有分组并自动发现 `test/browser/` 的其他回归用例。辅助模块在 `scripts/run-tests.mjs` 中单独排除。

## UI 系统

`public/ui/index.css` 是统一样式入口；颜色、尺寸、布局、常用控件和功能块各自管理。`features/navigation/profile-row.js` 共享导航展示，`ui/metrics.js` 让 JS 定位读取同一套 CSS 尺寸。维护规则和组件边界见 [UI 系统](ui-system.md)，可视化示例为 `/ui/showcase.html`。

上下文用量由 `shared/policies/context-usage/` 按 CLI 适配；原生计数/百分比优先，模型窗口表单独兜底，计费累计不参与上下文计算。详见 [上下文用量](context-usage.md)。

## 多会话运行与保活

Kiro 的 ACP 子进程按会话独立，查询账户信息另用延迟启动的控制进程；Codex 的 app-server 原生按线程并发，由适配器复用。回复锁和取消标记以“配置 ID + 会话 ID”为键：一个会话同时只运行一个回复，不同会话可并行。新建不等待其他会话；选择和模型操作按目标会话串行，配置级破坏操作仍等待相关任务。

服务端 SessionRunner 是活动任务的唯一来源；活动回复列表、取消和插话校验均从注册表派生，不再维护第二份活动回复 Map。在任何连接等待前按会话保留任务占用，回复、模型与压缩共用执行边界。服务端队列是唯一消费者，前端只编辑持久队列并发出继续/暂停意图，关闭页面后仍继续；后端启动时恢复启停意图，自动调度未暂停的待发队列，不重放已预留但结果不明的任务。切换只改变视图，任务完成只更新自己的状态。运行状态通过 activity 事件同步，页面刷新和事件重连读取活动会话列表。历史读取、CLI 连接和本地滚动分页分别管理，空会话清零分页，历史提示只在自己的请求期间显示。

异步界面操作在发起前通过 view-scope 捕获视图，导航时使旧捕获失效，包括 A→B→A 返回同一会话。上下文和历史列表使用独立 latest 通道防止乱序结果覆盖；持续任务使用固定的配置、会话和 activity，不因视图失效而取消。归档恢复保持离线；读取完成前切走，只更新记录，不抢回选择。SSE 回调必须属于当前 EventSource，已经关闭的旧订阅不能更新新界面。服务端快照只合并元数据，不能覆盖本地选中的会话；创建请求在等待连接前捕获表单内容。
打开页面的配置保持连接；没有页面订阅时，只要还有任一回复、压缩或生命周期操作，就续租保活。全部任务结束后，按 FOX_IDLE_MS（默认 60 秒）或断开页面的 FOX_GRACE_MS（默认 30 秒）回收 CLI、代理和登录进程；会话记录保留，再次选择时恢复。进程管理器沿用进程组与退出监护，后端异常退出时回收工具子进程。Kiro 会话子进程无待处理请求且空闲 10 分钟后回收，需要时重载；无需额外 Node 工作线程。

## 代理故障与本地路径

配置了代理的账户禁止自动切回直连，包括暂停代理后的连接、登录和出口查询。sing-box 仅生成 proxy-out 出站；CLI 与登录进程的大小写 HTTP_PROXY、HTTPS_PROXY、ALL_PROXY 统一指向该配置的本地代理，并将 NO_PROXY/no_proxy 覆盖为 localhost、127.0.0.1 和 IPv6 回环地址；不继承宿主的通配、域名或局域网绕过规则。启动先等待本地代理就绪；代理异常退出会中止该配置的 CLI 与登录进程。更改或暂停代理会停止旧连接，必须重新连接。代理端口由系统分配，避免不同配置的 ID 哈希碰撞串用出口。

这是应用管理连接的故障断连策略，不是操作系统防火墙：自行忽略代理环境的第三方工具，以及在系统浏览器中打开的登录页面，仍需独立配置代理或使用系统级网络隔离。

`shared/policies/local-paths.js` 识别本地路径，`public/ui/markdown.js` 将 Markdown 路径链接和路径行内代码渲染为按钮。实时对话和历史预览都绑定消息所属的会话。点击时，`shared/policies/tool-paths.js` 从已加载的消息中向前收集最多 32 条已完成工具的执行目录和文件位置，以用户消息、压缩和历史来源切换为界。工具卡片保留结构化路径，避免大文件输入截断后丢失位置。跳转不加载额外历史页，也不解析命令文本。

`server/infrastructure/files/file-manager.mjs` 直接打开绝对路径。相对路径依次检查会话工作目录、本轮工具路径、挂载的视频项目。工具路径按完整路径段匹配，视频项目只检查固定层级的项目根目录。同级多个匹配时，先取工具实际读写过的文件，再取会话最近操作的项目，仍无法区分才由用户选择。点击对话中的文件用系统默认程序打开，右键菜单打开所在目录；其他入口只打开目录。WSL 路径转换为 Windows 驱动器或当前发行版 UNC 路径。

压缩由后台任务执行，界面提交时携带固定会话 ID 和任务编号，再通过短请求查询结果。提交响应丢失时查询同一编号，短暂网络故障只重试查询，不重复发起压缩；持续断线会提示结果未确认。压缩结果和其他任务共用注册表，默认保留 10 分钟，总计最多 1000 条。

`public/core/api.js` 统一负责本地服务请求，`ui/dom.js` 只保留 DOM、提示和确认框等界面工具。调用方直接导入请求模块，不通过 UI 模块转发。公共 API 层合并相同的在途只读请求，对网络断线或超时最多重试 2 次（GET，以及明确只读的 context、usage、检查更新接口）。写入和任务提交不自动重发，连接中断时提示先确认结果；HTTP 业务错误不重试。压缩状态查询由专用轮询器控制重试上限。

`server/application/tasks/compaction-jobs.mjs` 集中管理压缩完成通知、任务结果和过期回收；主路由负责参数校验、会话忙碌检查及状态持久化。附件展示直接使用 `attachment-view.js`，编辑器不再转发展示接口。

## 队列与异步快照

队列按 ID 合并客户端相对基线的变更，保留其他窗口新增的条目；已派发条目记录有界的 queueConsumed，延迟保存或编辑不得重新入队。工作状态 revision 阻止旧持久快照覆盖新状态，在途保存期间收到的快照延后合并。队列运行快照携带后端 generation 与递增 revision，旧 HTTP 确认不得覆盖较新的 SSE 终态。编辑先暂停后续派发，保存后按原继续意图恢复；取消及失败仍暂停。待派发命令、已派发记录与最后结果分开保存，不自动重放结果不明的操作。

任务结果保留 10 分钟、最多 1000 条；回复接口支持 requestId 去重、异步受理和结果查询。取消针对固定会话，并在消息展开后、真正发出请求前检查取消标记。迟到的本地请求结束不能清除更新的服务端任务。

## 代理诊断与全屏

sing-box 的 connection 级日志只代表单条流失败，保留到每账户最近 80 条诊断及累计计数，不逐条弹气泡，也不据此判断进程已死。GET proxy-diagnostics 可读取诊断；启动、配置及进程退出继续明确报错，真实请求失败由请求入口反馈。回环请求不能通过远端代理访问本地后端 41877；公网出站仍只有 proxy-out，代理故障不回退直连。

聊天全屏由应用根布局统一控制，隐藏工作区顶栏及导航，并解除 session-surface 对全屏面板的层叠隔离；退出恢复原侧栏折叠状态。Electron 继续保留窗口控制标题栏。

## 边界回归

architecture 测试检查生产依赖图、跨端规则及缺失导入；session-runner、compression-queue、server-queue、runtime-resources 分别验证任务隔离、唯一队列消费者、无浏览器执行和资源回收。浏览器异步接口轮询统一使用 wait-for-async，检查已解析布尔值。chat-fullscreen 回归覆盖管理区隐藏、菜单关闭、Esc 恢复及桌面标题栏偏移。proxy-fail-closed 使用真实 curl 验证回环留在本机、外部目标仍进入代理。

## 队列与插话

- `shared/policies/queue.js` 统一识别可合并的提示和批量任务 ID。服务端 `server/application/queues/controller.mjs` 管理执行与插话确认。
- `public/features/composer/queue-edits.js` 负责编辑锁的续期、释放与重试。`queue-handoff.js` 只根据队列快照和已渲染的消息决定哪些条目还需要显示。
- `queue-view.js` 管理队列控件。回复期间，新消息先以正文样式显示，300 毫秒后仍需等待时展开队列控件。插话确认前一直保留内容，确认后最多等 3 秒接收正文。会话视图通过 `queueTranscript` 提供已显示消息、滚动过渡和状态行定位。

## 会话恢复与输入布局

- `server/application/connections/session-recovery.mjs`：恢复请求合并、恢复期间事件缓冲、失败回滚及配置恢复。`runtime.mjs` 负责运行时接线，`server/infrastructure/providers/codex.mjs` 负责原生线程恢复与替换。
- `public/features/composer/prompt-editor.js`：协调原生编辑、输入法、剪贴板及撤销。
- `public/features/composer/prompt-edits.js` 根据草稿和选区计算插入、剪切和删除范围，不访问 DOM。
- `public/features/composer/prompt-content.js`：生成附件和后台任务节点，维护占位提示与高亮。普通输入保留原生节点，仅在草稿结构变化时重建。
- `public/features/composer/prompt-document.js`：在草稿偏移量与浏览器选区之间转换，按完整标记计算附件和后台任务边界，忽略界面占位内容。
- `public/features/composer/prompt-layout.js`：高度上限处启用滚动，并在节点重建后保持光标可见。
- `public/features/composer/focus.js`：集中管理输入区操作后的焦点与选区恢复；启动层注册输入框、输入区和外置弹层，业务模块只改变自身界面的开合状态。菜单和阈值编辑完成后回焦，Tab 导航、外部点击及其他弹窗保留各自焦点。
- `public/ui/attachments.css`：输入框两行最小高度、五行最大高度；`chat-storage.js` 只同步草稿，不写高度。

问题分析与行为约束见 [交互修复说明](interaction-reliability.md)。

会话跨助手迁移的格式、过滤规则、发送和失败边界见 [迁移协议](session-transfer-protocol.md)。公共定义位于 `shared/contracts/session-transfer.js`。

会话创建时序、Kiro/Codex 进程差异及排查边界见 [创建协议](session-creation-protocol.md)。

- `server/infrastructure/processes/agent-env.mjs`：构造 CLI 子进程环境。账号状态由 KIRO_HOME/CODEX_HOME/XDG_* 隔离；Linux/WSL 下 HOME 保持真实用户目录，使 agent 能用到本机工具链。`FOX_HOME_MODE=isolated` 恢复 HOME 隔离（测试使用）。


## 桌面壳

- `electron/main.cjs` 管理窗口、后端生命周期和平台接入。
- `electron/update-ipc.cjs` 校验调用来源、注册更新 IPC 并转发状态。
- `electron/app-update.cjs` 管理检查、预下载、校验和安装交接。GitHub Release 与安装包传输由 `server/infrastructure/system/app-update.cjs` 提供，桌面控制器与后端检查端点共用。
