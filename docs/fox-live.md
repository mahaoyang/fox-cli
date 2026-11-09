# Fox Live：实时框图

`fox-live/v1` 是 Fox 应用协议，复用当前提供商的文件工具、HTTP 和 SSE，不替换 ACP / Codex app-server。

每次任务都会收到本会话信箱绝对路径。AI 应先建计划图，执行中更新节点和依赖，按实际结果更新状态。框图使用同一张 DAG 展示当前执行状态、实际观测和产物，不切换阶段视图。用户查看产物并批注，AI 按批注修正，继续完成任务；检查记录保留在协议中，不在界面增加检查统计或待验证提示。旧 `fox-flow` 围栏仍用于历史查看和无实时能力时的降级；已建立实时图后，历史消息不会自动覆盖它。

## 信箱

`FOX_DATA_DIR/runtime/<会话绑定哈希>/` 包含：

- `connection.json`：能力和路径。
- `requests/<requestId>.json`：AI 写入，先写临时文件，再原子重命名。
- `responses/<requestId>.json`：操作结果，`ok:false` 时不得视为执行成功。
- `events/<seq>.json`：事件原始记录。
- `snapshot.json`：后端权威快照，包含最新图、监控、事件处理状态、revision 和修改记录。AI 只读，禁止直接修改。

后端每秒扫描信箱和监控文件，不依赖文件系统通知可靠性。恢复时读取快照和监控当前值，不重放已经响应的操作，不自动重发投递结果不明确的事件。UI 关闭、切换会话、停止 AI 回复都不停止监控。归档/删除会话不再扫描和投递。

## 请求

```json
{
  "protocol": "fox-live/v1",
  "requestId": "plan-001",
  "type": "flow.replace",
  "baseRevision": 0,
  "payload": {
    "graph": {
      "title": "实现功能",
      "nodes": [{
        "id": "implement",
        "title": "实现",
        "status": "pending",
        "plan": {"goal": "实现需求", "acceptance": "关键路径验证通过"},
        "checks": [{"id": "behavior", "title": "关键路径", "status": "pending", "evidence": ""}],
        "artifacts": []
      }],
      "edges": []
    }
  }
}
```

图最多 80 节点、160 连线，不支持循环。节点状态为 `pending/running/done/error/waiting/skipped/cancelled`；检查记录状态为 `pending/passed/failed/unverified`。检查记录独立保存。

| type | payload |
| --- | --- |
| `flow.replace` | `{graph}`，建立/替换图，保留后端观测 |
| `flow.patch` | `{nodes?,removeNodeIds?,edges?,title?,reason?}`，节点按 id 合并；edges 提供时替换全部依赖 |
| `node.update` | `{nodeId,update}`，更新执行状态、说明、计划、产物；不能覆盖 observation |
| `check.update` | `{nodeId,checks}`，替换该节点的 检查记录 |
| `watch.create` | `{watchId,nodeId,source:{kind,path},staleMs?}` |
| `watch.stop` | `{watchId}` |
| `events.ack` | `{throughSeq}`，确认已应用至该编号的所有事件 |

前四种操作必须携带快照中最新 `baseRevision`，观测更新也会增加版本；冲突返回 `revision_conflict`，读取最新快照，用新 requestId 重新计算请求。同一 requestId 永久返回原响应；复用编号发送不同内容会拒绝。请求及状态文件上限 1 MiB。每会话最多 10000 请求、80 监控、2000 未处理事件。修改记录保留最近 200 条。

监控类型：`json-file`（明确状态）及 `file-exists`（只显示存在性，不标记完成）。路径必须是本机绝对路径，每节点最多一个活动监控。状态文件示例：

```json
{"status":"running","progress":62,"message":"正在构建","artifacts":[]}
```

`status` 支持 pending/running/done/error/waiting/cancelled。进度范围 0–100。更新时间采用实际文件 mtime；超过 staleMs（默认 60 秒）显示可能过期，保留最后状态。读取失败显示原因，不把文件缺失判为执行失败。完成、失败和取消产生 `watch.terminal` 事件。

## 双向事件

框图批注既可作为原有消息附件发送，也可在实时图中点击“发送调整”，立即持久化为 `user.annotation`。

- `pending`：已保存，等待模型读取或下一轮上下文。
- `delivered`：运行中插话明确受理，或自动新任务已交给 SessionRunner。
- `unconfirmed`：接收结果不明，不自动换通道重试。
- `processed`：AI 用 events.ack 确认已实际应用。

snapshot.events 中的 delivery 是当前处理状态；events 文件是原始记录。模型在工具调用间隙读取快照；每次新任务也会收到读取信箱的指令。运行中仅在提供商声明 steer 能力时主动插话；AI 空闲时不会因批注自动启动新任务；用户停止当前任务后，可提交节点批注，再通过常规输入框主动发送消息。新任务上下文会读取待处理批注。普通进度不唤醒 AI，终态与批注进入事件收件箱。

HTTP：`GET /api/instances/:id/live?sessionId=...` 取快照；同地址 POST `{request}` 或 `{annotation}`。使用现有本地服务访问控制。SSE `fox-live` 按账户推送带 sessionId、revision 的完整快照；前端拒绝旧版本，重连重新读取快照。


## 代码职责

- `shared/contracts/live.js`：协议标识、操作列表与统一错误。
- `server/domain/live.mjs`：图修改、监控配置和确认规则，只修改候选状态，不读写文件或投递事件。
- `server/infrastructure/persistence/live.mjs`：会话目录、快照、请求与响应的原子落盘。
- `server/infrastructure/files/live-observation.mjs`：读取任务文件，生成观测与规范化产物。
- `server/application/live/service.mjs`：版本、幂等、事务提交、轮询和事件状态。
- `server/application/live/delivery.mjs`：根据会话状态和提供商能力选择投递方式，任务执行仍交给 SessionRunner。
- `server/transport/live.mjs`：HTTP 参数与响应适配，沿用统一路由注册。
- `public/modules/flow-live.js`：HTTP/SSE 通信；框图面板负责视图与交互。

启动层只组装依赖；AI 上下文说明在 `server/application/live/context.mjs` 维护。快照是统一状态源，前端和监控文件均通过明确接口更新它。
