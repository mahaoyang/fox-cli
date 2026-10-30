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

## 历史、压缩与协议

历史分页属于会话视图。切换时重置分页加载标记，旧请求完成前核对归属；首屏只显示当前消息窗口；仅当阅读位置接近顶部（或内容不足一屏）时才补载上一批，不会自动加载全部历史。加载提示延迟 300ms 显示，避免短加载闪烁。每批补载通过统一视口模块恢复消息锚点。验证：`test/browser/history-loading.mjs`。

压缩是上下文操作，本地消息保留灰色记录，不应因为压缩成功而让用户丢失操作线索。验证：`test/compaction-history.mjs`。

运行期间发送遵循协商到的提供商能力。支持插话时调用对应协议；不支持时 Enter 入列，输入框继续可编辑，允许执行后由会话队列接续。验证：`test/steering-submit.mjs`、`test/compression-queue.mjs`。

创建与失败状态归属于会话主体，保存失败归属于输入区域，设置结果归属于设置区域；减少独立弹窗与气泡。创建失败在创建进度原位置展示原因，保留用户输入。

## 维护边界

前端视图切换不改变后台任务生命周期；前端编辑缓冲不成为第二个任务执行器。恢复规则不依赖 DOM，布局规则不访问持久存储，提供商协议转换不决定 UI 展示。生产导入边界由 `test/architecture.mjs` 检查。

### Transcript viewport ownership

`public/modules/transcript-viewport.js` owns scroll positioning. It saves a per-session message key and viewport offset, or a bottom-follow state. Rendering captures that state before DOM changes and restores it synchronously; ResizeObserver applies the same rule when message or viewport dimensions change later. Browser scroll anchoring is disabled in this managed viewport. Delayed programmatic scroll events at the last written offset do not overwrite the reading anchor.

`transcript-window.js` retains the loaded range by session rather than array identity and includes the saved anchor on restore. The latest viewport renders first; a single scheduled background batch then expands earlier history until complete, without requiring scroll events. Streaming renders reuse the pending batch instead of postponing it. Each batch uses the same synchronous anchor restoration as other renders; scrolling near the top can request a batch sooner. Session changes cancel the pending timer, and in-flight callbacks verify session and message-array ownership. `transcript-renderer.js` retains records by session and message key (provider ID where available, otherwise replay index). The fallback assumes chronological replay with stable indices; a provider that reorders history should supply persistent IDs.

Browser coverage in `test/browser/history-loading.mjs` checks every animation frame during prepend and streaming, plus session restoration through an empty loading state, delayed content growth and viewport resizing.

### Compaction completion and queue handoff

The task reducer in `session-activity.js` owns the visible phase: starting a prompt clears the compaction clock, and a late completion cannot clear a newer task. The persisted `fox_compaction` terminal marker also stops the clock immediately, independent of HTTP polling. Replaying history does not modify live activity.

Queue automation owns compression while draining; frontend context events do not schedule a second automatic job. Server automation observes `compactionBlocked`, which compression sets and an accepted user prompt rearms. Explicit compression followed by a queued prompt therefore cannot immediately trigger another automatic compression against stale context usage.

Queue consumption occurs when the prompt service has prepared attachments and published the user history packet. The internal `onAccepted` callback then removes that exact queue ID and persists its consumed marker. Preparation failures leave the message queued and pause execution. This keeps slow attachment/context preparation from creating a gap between queue removal and transcript display.

### 迁移历史正文

所有助手共用 `shared/policies/transfer-dialogue.js` 的消息类型规范。迁移发送历史仅接收 `user` / `assistant` 文本；系统状态标签、工具记录、思考记录不进入历史正文。新历史与旧迁移种子在统一序列化入口应用此规则，Codex 原生历史读取同样汇入该入口。规则不按显示文案匹配，用户或助手引用系统标签的正文原样保留；本地历史和界面标签不受影响。压缩摘要仍由独立摘要通道处理。
