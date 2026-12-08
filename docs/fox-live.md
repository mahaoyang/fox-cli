# Fox Live：实时框图

`fox-live/v1` 是 Fox 应用协议，复用当前提供商的文件工具、HTTP 和 SSE，不替换 ACP / Codex app-server。

框图面板与“实时”开关按会话保存在浏览器中，默认关闭。开关位于“示例”左侧、注入按钮左侧。打开面板或切换开关不会注入指令；手动点击按钮只追加到输入框，由用户编辑、发送。普通消息不自动附加协议。

| 实时开关 | 注入规划 | 注入分析 |
| --- | --- | --- |
| 关闭（默认） | 非实时，回答结束输出完整图 | 非实时，回答结束输出流程与核实的产物 |
| 开启 | 实时协议，规划与后续明确实施时更新信箱 | 仍为非实时，不读取信箱指令 |

## 非实时协议与任务生命周期

`fox-flow/v1` 使用回答中的完整 `fox-flow` JSON 围栏，不读取或写入实时信箱，不创建监控，不要求过程更新。图包含 `title`、`nodes`、`edges`；节点包含 `id`、`title`、`status`、`plan:{goal,acceptance}`、`checks:[{id,title,status,evidence}]`、`artifacts:[{label,path,kind}]`。产物须核实绝对路径，kind 为 file 或 directory；没有产物时使用空数组。依赖不得循环，检查与节点状态不得把推测标成完成。完整注入文本由 `public/components/session-panels/flow-panel-content.js` 中的 `flowOfflineProtocol` 定义。

- 每次手动注入默认开始独立范围。规划针对接下来要做的任务；分析只再现最近一次已完成的工作，不累加整场会话。新范围替换当前图，旧图可从历史查看，真实文件不删除。
- 规划输出后等待确认，不自行实施。只有用户明确要求实施、继续同一任务或批注当前图才续接。非实时续接仍输出完整图；实时续接用增量协议。保留相关证据，移除不相关节点。
- 交付、取消或切换任务即结束当前范围。实时任务结束应停止本任务全部 watch 并保留最终图；关闭面板本身不代表任务结束。非实时分析在输出完整图后结束。失败和待验证项如实保留。
- 普通后续消息不自动延续框图要求；结束后的修正需要明确指定原任务。此规则由手动注入的模型指令表达，不是服务端自动判断任务完成。旧上下文无法撤回。
- 非实时结果优先展示回答中的最新完整图，不被已有实时快照遮盖。历史与信箱保留策略独立于任务结束，永久删除会话时才回收信箱。

## 注入文本的会话管理

手动指令使用版本化 `⟦框图指令:<URI 编码 JSON>⟧` 专用 token，字段为 `version:1`、`mode:plan|analysis`、`live:boolean`、`text`。分析禁止 live=true。输入框与历史显示简短标签；原始草稿、队列、历史及完整导出保留 token，实际发送才在附件/特殊内容解析入口展开，不作为普通附件读取。

迁移/应用续接上下文及其预算摘要去掉有效指令 token 的正文，保留混合消息的正常文字；纯指令轮次留下非指令占位，保持问答边界。历史正文搜索排除该正文；完整历史预览和导出保留，供审计。复制时私有剪贴板格式保留 token，普通文本使用标签。未知版本或损坏 token 不静默删除，发送时报错。旧版未标记的协议不按关键词猜测删除；提供商原生摘要中已经展开的协议也无法可靠识别，需要后续单独处理。以上过滤不影响当前请求正常发送，也不会撤回模型原生会话中已有的指令。

## 信箱

`FOX_DATA_DIR/runtime/<会话绑定哈希>/` 包含：

- `connection.json`：能力和路径。
- `requests/<requestId>.json`：AI 写入，先写临时文件，再原子重命名。
- `responses/<requestId>.json`：操作结果，`ok:false` 时不得视为执行成功。
- `events/<seq>.json`：事件原始记录。
- `snapshot.json`：后端权威快照，包含最新图、监控、事件处理状态、revision 和修改记录。AI 只读，禁止直接修改。

后端首次打开信箱时即原子写入 revision 为 0 的空快照，无需先提交图操作。启动恢复旧信箱时也会补齐缺失快照；已有快照保持原样，读取失败不会重置数据。若安装版仍只有连接文件而没有快照，应检查实际运行的后端版本：工作区修改需要部署并重启后端才会生效。

后端每秒扫描信箱和监控文件，不依赖文件系统通知可靠性。恢复时读取快照和监控当前值，不重放已经响应的操作，不自动重发投递结果不明确的事件。UI 关闭、切换会话、停止 AI 回复都不停止监控。归档/删除会话不再扫描和投递。

## 文件生命周期

信箱以 `[账户 id, 会话 id]` 的 SHA-256 绑定，归属由 `owner.json` 记录；不同会话不共用目录。首次读取框图、请求手动指令或调用协议时按需创建；仅打开普通聊天不创建新信箱。启动时枚举 owner，只恢复仍存在且未归档的会话。

| 文件 | 创建与更新者 | 保留和清理 |
| --- | --- | --- |
| `owner.json` | 后端打开信箱时写入归属 | 随信箱保留，供重启恢复 |
| `connection.json` | 后端打开时刷新能力和目录 | 随信箱保留，不代表后端进程当前在线 |
| `snapshot.json` | 后端首次打开初始化，每次协议提交、事件或观测变化更新 | 权威状态；重启读取，损坏时报错，不重置 |
| `requests/*.json` | AI 或工具原子提交；HTTP 请求直接经过服务，不生成此文件 | 已响应的文件不再扫描；随信箱保留 |
| `responses/*.json` | 后端扫描文件请求后原子写入 | AI 必须检查结果；随信箱保留 |
| `events/*.json` | 后端产生批注或监控终态时写入原始事件 | 不跟随 delivery 更新；当前状态读快照；随信箱保留 |
| `*.tmp` | 写入者在原子重命名前使用 | 不作为请求消费；中断残留随信箱清理 |
| 外部监控文件、节点 artifacts | 任务或用户创建，信箱只读取、引用 | 不属于信箱，不因停止监控或删除信箱而删除 |

生命周期边界：

- 关闭面板、切换会话、停止 AI 回复：保留信箱和监控。`watch.stop` 只停指定监控，保留配置、观测和产物；移除节点会使对应监控失活。
- 归档：保留全部文件，暂停扫描与投递；恢复会话后可继续使用。后端退出清除定时器和内存绑定，保留磁盘状态；不以退出作为完成任务的依据。
- 永久删除会话：经现有会话删除回调释放内存绑定，递归删除该绑定的整个信箱，包括快照、请求、响应、事件和临时残留；不删除其他会话或外部产物。已在等待中的异步投递不得重建信箱。历史保留策略最终调用同一删除流程。
- 不单独按时间删除请求、响应或 receipts：幂等结果依赖它们；每会话请求上限为 10000。快照 changes 只保留最近 200 条，events 达到 2000 时先移除已 processed 项，原始事件文件保留至信箱删除。
- 旧版本遗留的无主目录、无法解析 owner 的目录和删除失败残留不按“会话缺失”自动擦除，避免启动加载不全或损坏时误删。需要人工核对归属后处理；本次不批量清理现有 runtime。永久删除回调清理失败会向调用方报错。

以上新清理逻辑与初始化修复一样，需要部署并重启实际运行的后端才生效。信箱不是交付物归档库；需要长久引用的交付物应保存在独立工作区。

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

snapshot.events 中的 delivery 是当前处理状态；events 文件是原始记录。模型在工具调用间隙读取快照；仅用户手动发送的分析指令包含读取信箱要求。运行中仅在提供商声明 steer 能力时主动插话；AI 空闲时不会因批注自动启动新任务；用户停止当前任务后，可提交节点批注，再通过常规输入框主动发送消息。用户手动请求分析时读取待处理批注。普通进度不唤醒 AI，终态与批注进入事件收件箱。

HTTP：`GET /api/instances/:id/live?sessionId=...` 取快照；同地址 GET 加 `instruction=1` 获取本会话协议文本供手动追加；POST `{request}` 或 `{annotation}`。使用现有本地服务访问控制。SSE `fox-live` 按账户推送带 sessionId、revision 的完整快照；前端拒绝旧版本，重连重新读取快照。


## 代码职责

- `shared/contracts/live.js`：协议标识、操作列表与统一错误。
- `server/domain/live.mjs`：图修改、监控配置和确认规则，只修改候选状态，不读写文件或投递事件。
- `server/infrastructure/persistence/live.mjs`：会话目录、快照、请求与响应的原子落盘。
- `server/infrastructure/files/live-observation.mjs`：读取任务文件，生成观测与规范化产物。
- `server/application/live/service.mjs`：版本、幂等、事务提交、轮询和事件状态。
- `server/application/live/delivery.mjs`：根据会话状态和提供商能力选择投递方式，任务执行仍交给 SessionRunner。
- `server/transport/live.mjs`：HTTP 参数与响应适配，沿用统一路由注册。
- `public/components/session-panels/flow-live.js`：HTTP/SSE 通信；框图面板负责视图与交互。

启动层只组装依赖；AI 上下文说明在 `server/application/live/context.mjs` 维护。快照是统一状态源，前端和监控文件均通过明确接口更新它。
