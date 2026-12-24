# 会话与输入交互修复说明

## 分析方法

从触发条件追踪状态归属：启动恢复、输入与清空、切换会话、回复期间编辑、压缩、历史分页分别由谁写状态。优先消除同一状态的多个写入者，再判断更新发生在输入事件、DOM 重建还是浏览器布局阶段。不能把“切换页面后正常”作为修复，因为这通常意味着首次更新路径没有完成。

本轮整理保留接口、存储格式和 CLI 协议，将已验证的行为收拢到模块中，没有整体搬迁目录。

## 原生线程恢复

Codex 未产生对话的线程可能没有可恢复的 rollout。应用保存的配置、会话信息事件仍会让事件数组非空，因此不能用数组长度判断是否存在对话。

`session-recovery.mjs` 统一检查用户消息、助手消息、思考及工具事件。仅有元信息时允许适配器替换缺失线程；已有内容时恢复失败保留历史并报告原因。已有 continuation 的接续语义沿用原规则。

运行时负责请求恢复，恢复模块合并同会话并发请求并维护恢复状态，Codex 适配器负责原生 ID 和逻辑 ID 的映射。恢复失败回填原事件，不能通过清空历史掩盖错误。

验证：`test/session-reconnect.mjs`、`test/codex.mjs`。

## 输入框与草稿

输入框默认两行，内容自然扩展到五行，达到上限后才允许右侧滚动条。CSS 统一高度与行高；草稿同步不再保留 textarea 的行内高度写入。这样输入和清空都立即触发布局，不依赖切页重新同步。

编辑器负责文本、附件原子节点、选区和撤销。布局模块负责上限滚动和光标可见性：节点重建后先读取布局，再按光标位置滚动。普通回复状态刷新与相同草稿值不重建输入节点；附件插入保留选区，避免光标归零。

验证：`test/browser/prompt-editor-history.mjs` 覆盖真实逐行输入、两至五行高度、超过上限的光标跟随、清空即时回收和撤销；`test/chat-storage.mjs` 验证草稿隔离与同步。

附件和后台任务的偏移量按完整草稿标记计算。普通输入保留浏览器的文本节点。输入法组合期间只更新显示，提交后再核对标记位置。队列和主输入框各自更新自己的高亮范围。相关测试见 `test/prompt-edits.mjs` 和 `test/browser/prompt-editor-history.mjs`。

## 流式回复与展开操作

浏览器在鼠标松开时完成点击。流式更新期间保留同一消息中仍存在的折叠标题，避免替换按下时的目标。步骤按钮由当前步骤组创建并绑定，复用会话容器时不会保留旧会话的点击处理器。

用户展开内容时暂停跟随底部。视口按消息的外框尺寸变化恢复阅读位置，包括内边距和边框变化。用户主动滚动后重新判断是否跟随底部，也可以直接点击回到底部。

`test/browser/transcript-performance.mjs` 在按下和松开之间插入流式更新，检查原生展开、焦点、选区与步骤组。`test/browser/history-loading.mjs` 在首轮布局完成后改变消息高度，检查阅读位置。两项测试随 `npm run test:browser` 执行。

## 历史、压缩与协议

历史分页属于会话视图。切换时重置分页加载标记，旧请求完成前核对归属；首屏只显示当前消息窗口；仅当阅读位置接近顶部（或内容不足一屏）时才补载上一批，不会自动加载全部历史。加载提示延迟 300ms 显示，避免短加载闪烁。每批补载通过统一视口模块恢复消息锚点。验证：`test/browser/history-loading.mjs`。

压缩是上下文操作，本地消息保留灰色记录，不应因为压缩成功而让用户丢失操作线索。验证：`test/compaction-history.mjs`。

运行期间按 Enter 将输入追加到会话队尾，队列启用时自动接续。验证：`test/steering-submit.mjs`、`test/compression-queue.mjs`。

创建与失败状态归属于会话主体，保存失败归属于输入区域，设置结果归属于设置区域；减少独立弹窗与气泡。创建失败在创建进度原位置展示原因，保留用户输入。

## 维护边界

前端视图切换不改变后台任务生命周期；前端编辑缓冲不成为第二个任务执行器。恢复规则不依赖 DOM，布局规则不访问持久存储，提供商协议转换不决定 UI 展示。生产导入边界由 `test/architecture.mjs` 检查。

### Transcript viewport ownership

`public/features/conversation/transcript-viewport.js` owns scroll positioning. It saves a per-session message key and viewport offset, or a bottom-follow state. Rendering captures that state before DOM changes and restores it synchronously; ResizeObserver applies the same rule when message or viewport dimensions change later. Browser scroll anchoring is disabled in this managed viewport. Delayed programmatic scroll events at the last written offset do not overwrite the reading anchor.

`transcript-window.js` retains the loaded range by session rather than array identity and includes the saved anchor on restore. The latest viewport renders first; a single scheduled background batch then expands earlier history until complete, without requiring scroll events. Streaming renders reuse the pending batch instead of postponing it. Each batch uses the same synchronous anchor restoration as other renders; scrolling near the top can request a batch sooner. Session changes cancel the pending timer, and in-flight callbacks verify session and message-array ownership. `transcript-renderer.js` retains records by session and message key (provider ID where available, otherwise replay index). The fallback assumes chronological replay with stable indices; a provider that reorders history should supply persistent IDs.

Browser coverage in `test/browser/history-loading.mjs` checks every animation frame during prepend and streaming, plus session restoration through an empty loading state, delayed content growth and viewport resizing.

### Compaction completion and queue handoff

The task reducer in `session-activity.js` owns the visible phase: starting a prompt clears the compaction clock, and a late completion cannot clear a newer task. The persisted `fox_compaction` terminal marker also stops the clock immediately, independent of HTTP polling. Replaying history does not modify live activity.

Queue automation owns compression while draining; frontend context events do not schedule an automatic job. Automatic compression is triggered only after a successful assistant reply. Its only rejection conditions are: the previous action was a compression (manual and automatic both count), or the latest context usage is within the configured limit. Missing usage waits for the next context update. Work already executing waits through the queue; an existing compression is coalesced, then counts as the previous compression. Duplicate completion notifications are idempotently deduplicated, not treated as another rejection condition. Legacy `compactionBlocked` and user-pause state do not suppress a qualifying reply.

Queue consumption occurs after the ACP prompt request returns successfully. An explicit provider rejection leaves the command at the queue head; its user history packet carries the queue command ID so retry does not duplicate the transcript. Preparation failures likewise leave the message queued.

Automatic compaction is attempted once and consumed on failure or an unconfirmed result, including rate limits; the following prompt continues. Other failed/unconfirmed compactions also skip, but an explicit manual compaction rate limit retains the item and pauses. Prompt rate limits pause without retry; direct prompt failures restore the input. Cancellation pauses the remaining queue.

### 迁移历史正文

所有助手共用 `shared/policies/transfer-dialogue.js` 的消息类型规范。迁移发送历史仅接收 `user` / `assistant` 文本；系统状态标签、工具记录、思考记录不进入历史正文。新历史与旧迁移种子在统一序列化入口应用此规则，Codex 原生历史读取同样汇入该入口。规则不按显示文案匹配，用户或助手引用系统标签的正文原样保留；本地历史和界面标签不受影响。压缩摘要仍由独立摘要通道处理。

## 消息提交与队列接续约定

所有提供商共用以下输入规则：

| 操作或结果 | 消息去向 | 后续执行 |
| --- | --- | --- |
| 空闲时 Enter | 直接发送；已有排队消息时追加到队尾 | 已暂停的队列等待“继续” |
| 回复或压缩期间 Enter | 追加到当前会话队尾 | 当前任务结束后按队列状态接续 |
| 停止期间提交 | 入列并保存 | 停止完成后显示“继续” |

队列是否启用和是否正在消费由服务端 queue 快照决定。普通回复和压缩的 HTTP 完成回调不能修改此状态。任务快照负责执行阶段以及停止按钮，不受本地请求是否返回影响。队列标题只显示待处理条数；当前任务状态由对话活动和队列操作按钮表达，避免狭窄布局下状态文案挤占标题。

同会话的队列控制请求按顺序发送；停止立刻作废尚未发送的 resume，已发出的 resume 后补 pause。每次 resume 前先保存最新队列，保存失败保留可恢复状态。入列绑定提交时的会话，迟到响应不能清空另一会话或后来编辑的草稿。

验证：`test/steering-submit.mjs`、`test/queue-controls.mjs`、`test/view-state.mjs`、`test/compression-queue.mjs`、`test/server-queue.mjs`、`test/codex.mjs`。

### 工作目录文件与附件预览

会话工作目录中的文件统一作为本机路径引用：`@` 选择直接生成路径标记；桌面版粘贴或拖入小文件时，先由服务端按真实路径确认是否在工作目录内，确认后不读取、上传、复制或展开文件内容。已有本地文件附件标记在发送时也按路径处理。外部文件沿用原有附件策略；浏览器无法取得源文件完整路径时仍按上传文件处理，不凭文件名推断归属。

输入框、队列和对话中的文件标记共用悬停预览，文件名及大小下方、预览内容上方显示实际磁盘路径。路径保持单行，短路径完整显示，长路径右对齐保留末尾、左侧渐变隐去。元信息与预览内容以细分隔线区分。图片以图片预览，文本仅读取有界片段，目录和不支持的文件保留普通提示，不执行文件内容。

### 队列空闲与暂停

`enabled=false` 表示空闲或用户停止。仅用户主动停止（user）、轮到正在编辑的待发送项（editing）、队列为空时停止消费。CLI 正常结束、失败、取消、限流均收尾当前项并继续后续项，不自动重发失败项。编辑后面的项不阻止前面的项执行；结束编辑自动接续，不能覆盖编辑期间发生的用户停止。运行中项单独保存在 `queueRunning`，不显示在任务队列中。

队列控制器在异步保存完成前后保持同一身份，避免旧 drain 的清理删除并发 resume 创建的执行状态；保存期间新增的工作会在保存完成后接续。


### 最少请求：聊天优先

Kiro V3 是 CLI 引擎版本，仍协商 ACP protocolVersion 1。依据官方迁移指南：https://kiro.dev/docs/cli/v3/acp-migration/ 。不添加协议未声明的批处理字段；可选方法须以运行时能力为准。

普通聊天只发送一次 session/prompt（必要的首次连接、会话恢复、用户选择模型及工具权限交互除外）。上下文从 session/update 的 context_usage / usage_update 滚动更新，按会话和模型缓存；没有数据显示 —，不因发送、恢复、切换模型、压缩完成而查询。自动压缩只在普通对话正常回复结束时读取已上报的上下文缓存，达到阈值且未命中重复压缩锁时，在待执行队首插入一次压缩；发送用户消息时不检查。压缩完成、失败或取消都不触发新的压缩检查。

本轮积分只使用 turn_completion 中 CLI 主动报告的数据，缺失就不显示；不再为积分估算查询请求前后余额。账号额度每次成功建立连接后初始化查询一次（不阻塞聊天）；之后只在用户点击账户列表或聊天栏的刷新按钮时查询一次。不轮询、不因窗口恢复、导航、会话初始化或回复结束而查询，不做网络自动重试；手动刷新期间合并重复点击。保留旧积分估算历史的显示兼容。额度缓存可能过时，因此基于额度的账号切换也不保证及时。

模型能力在连接时只读取一次模板；空目录不轮询，模型菜单复用缓存和会话配置事件，不因菜单预览重复查询模板。

Codex 额度通过 `account/rateLimits/updated` 被动写入缓存；通知不触发查询，省略字段保留旧值，迟到的主动查询不得覆盖新通知。Codex 任务和压缩使用 `turn/*`、`item/*` 通知收尾，不再每 30 秒读取完整线程。Kiro 压缩沿用 summarization 状态通知。压缩计时统一取服务端任务的 `startedAt`，恢复订阅和切换会话不重置。

任务队列只展示待执行项。消费前将当前项保留在服务端 `queueRunning`，从待执行列表移除；前端编辑、删除、排序和迟到保存不得改变该项。手动压缩与普通消息一样追加到待执行队尾，按提交顺序执行；只有自动压缩插到待执行队首，顺序为当前执行 → 自动压缩 → 其余待执行任务。连接或待选模型设置失败时恢复待发顺序并暂停，用户在派发前停止也会保留原项。单项执行失败记录结果后继续。后端重启将失去执行归属的预留项标记为待核实，持久化后仅调度未暂停的待发项。
