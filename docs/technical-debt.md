# Fox 前后端技术债扫描

2026-12-24 · 扫描基线为 1.0.158（`ba1c3f0`）及架构整理后的工作树，修复版本为 1.0.159。

按 [架构约定](architecture.md) 第 1、5、6、7、8 节检查组件隔离、状态归属、队列交接、任务结果和断线恢复。优先修复能中断后端或丢掉未发送内容的 3 项。其余 7 项按用户影响和修复依赖排列。下表记录修复前的表现，10 项已在 1.0.159 处理。

| 编号 | 优先级 | 触发条件和影响 | 验证方式 |
| --- | --- | --- | --- |
| 01 | P1 | 会话删除后编辑租约续期，后台消费发生未处理的异常 | 队列用例 |
| 02 | P1 | 待应用模型失效，尚未发出的整批输入被消费 | 模拟后端、队列用例 |
| 03 | P1 | 工作状态超限时返回成功并截断，长队列追加还可能超过 HTTP 上限 | 模拟后端、传输层 |
| 04 | P2 | 同一会话的迟到快照覆盖已经显示的消息 | Chromium、模拟后端 |
| 05 | P2 | SSE 重连后草稿和队列仍停留在断线前 | Chromium、模拟后端 |
| 06 | P2 | 一个会话保存卡住，另一会话后续保存及队列操作受阻 | 前端模块 |
| 07 | P2 | 后续压缩覆盖上一任务的查询结果 | 压缩服务和查询用例 |
| 08 | P2 | 读取队列列表触发恢复与调度，恢复时机依赖首次访问 | 队列用例、启动路径审查 |
| 09 | P2 | 组件可用性查询失败后，已停用的组件入口重新出现 | Chromium、模拟后端 |
| 10 | P3 | 输入一次遍历全部会话并序列化草稿与队列 | Chromium 合成负载 |

## 修复与回归

| 编号 | 1.0.159 的处理 | 回归用例 |
| --- | --- | --- |
| 01、02、08 | [队列控制器](../server/application/queues/controller.mjs) 检查会话和控制器身份，预检失败保留队列并暂停。启动时先持久化待核实结果再调度，查询不触发执行。 | [删除、预检和重启](../test/queue-recovery.mjs)、[编辑与任务交接](../test/compression-queue.mjs) |
| 03 | [容量契约](../shared/contracts/work-state.js) 统一条数、字符和字节上限。队列只传顺序及改动行，服务端合并后整笔校验，拒绝超限时恢复输入。 | [边界与并发追加](../test/queue-recovery.mjs)、[输入恢复](../test/steering-submit.mjs)、[长文本](../test/resource-state.mjs) |
| 04 | [快照交接](../public/features/history/snapshot.js) 保留读取期间的实时消息，按版本衔接增量，换代重新读取。 | [分片和换代](../test/history-snapshot.mjs)、[迟到响应](../test/browser/session-recovery.mjs)、[切换竞态](../test/browser/navigation-races.mjs) |
| 05、06 | [工作状态](../public/core/resource-state.js) 按会话或关联组串行保存。重连按版本补读，写超时先核对服务端状态，意外 404 保留错误与待写内容。 | [写入隔离与重试](../test/resource-state.mjs)、[重连与未保存输入](../test/browser/session-recovery.mjs) |
| 07 | [压缩查询](../server/application/state/queries.mjs) 从统一任务注册表按完整身份读取，后续压缩不覆盖前次结果。 | [连续压缩与重复提交](../test/queue-recovery.mjs)、[取消和超时](../test/compaction.mjs) |
| 09 | [组件入口](../public/components/index.js) 优先使用首页响应中的可用性声明，独立查询故障不再使停用项重新出现。 | [组件隔离](../test/browser/optional-components.mjs)、[接口故障](../test/browser/session-recovery.mjs) |
| 10 | [草稿保存](../public/features/composer/chat-storage.js) 直接更新变更键，普通输入无需复制队列，附件完成仍回写原草稿。 | [千会话访问计数与附件](../test/chat-storage.mjs) |

## 验证范围

运行 `npm run test:full` 和 `npm run test:browser`。浏览器用例使用隔离目录和模拟 CLI。输入性能用访问次数断言，避免将特定机器的耗时作为验收条件。

原扫描的三项边界样本是 501 条消息、200001 个汉字的草稿，以及向含 17 万个汉字的队列追加短消息。最后一项原请求为 1020119 字节，当前测试要求增量请求小于 300 字节。
