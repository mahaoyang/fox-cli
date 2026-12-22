# 会话迁移协议（Fox v3）

本协议约束 Fox 在不同配置、不同助手之间迁移会话的行为。它不是 CLI 原生会话格式，也不要求目标助手读取源助手的原生会话文件。Codex、Kiro 及后续适配器必须经同一历史序列化入口，通过目标助手的 `session/prompt` 接收可读历史。

本文描述当前实现；协议版本仍为 3，本次整理不改变现有存储和发送格式。

## 1. 公共定义与职责

| 位置 | 职责 |
| --- | --- |
| `shared/contracts/session-transfer.js` | 版本、历史正文预算、可迁移对话角色、协议发送文本块 |
| `shared/policies/transfer-dialogue.js` | 所有助手共用的对话类型白名单 |
| `server/application/sessions/transfer-context.mjs` | 历史折叠、摘要边界、完整轮次预算、迁移种子与旧格式升级 |
| `server/application/sessions/transfer-*.mjs` | 源助手原生历史适配、工作目录和附件移动 |
| `server/application/sessions/transfer-references.mjs` | 引用重定位、文件正文剥离、路径与名称降级 |
| `server/application/sessions/transfer-settings.mjs` | 设置兼容与待处理状态交接 |
| `server/transport/sessions.mjs` | 迁移请求、锁、提交与回滚 |
| `server/application/tasks/prompt.mjs` | 首次发送前重建上下文、调用协议、成功后消费 |

适配器可以提取原生摘要和对话，不能自行拼接另一套迁移历史，不能绕过共用过滤与预算。

## 2. 发起迁移

`POST /api/instances/:sourceId/transfer`

```json
{"sessionId":"source-session-id","targetId":"target-profile-id"}
```

成功响应：

```json
{"targetId":"target-profile-id","sessionId":"new-target-session-id"}
```

目标必须是另一份可用配置；源会话必须存在且未归档。按配置 ID 排序取得两端生命周期锁。两端存在活动回复时拒绝迁移。仅移动源配置拥有的独立项目目录；导入、外部、共享或嵌套共享目录拒绝迁移。跨文件系统不降级为复制。

## 3. 历史有两种用途

本地完整历史用于展示、审计与重建；迁移历史正文用于给目标助手补充上下文。两者不能混用。

| 内容类型 | 本地历史 | 发给目标助手的历史正文 |
| --- | --- | --- |
| 用户正文 `user` | 保留 | 按完整轮次和预算保留 |
| 助手正文 `assistant` | 保留 | 按完整轮次和预算保留 |
| 系统状态 `status` / `system` | 保留已有记录 | 排除 |
| 工具记录 `tool`、思考 `thought` | 保留已有记录 | 排除 |
| 可迁移压缩摘要 | 保留 | 作为独立 `summary` 行 |
| 历史附件 | 保留元数据及迁移后的文件 | 仅路径或名称，不读入文件本体 |
| 草稿、未发送队列 | 迁移工作状态 | 不冒充已经发生的历史对话 |

“上下文已压缩”“压缩失败”等 UI 标签按消息类型排除，不按文案做字符串删除。用户或助手正文里讨论同名标签仍是正文，原样参与预算。新历史和旧迁移种子应用相同白名单。过滤不删除本地历史。

应用自己生成的 `context_notice` 是对历史性质、缺失摘要和省略情况的必要说明，可以发送；它不是从界面复制的状态标签。

## 4. 历史正文格式

UTF-8 JSONL，每行一个对象：

```jsonl
{"role":"context_notice","text":"历史范围和使用说明"}
{"role":"summary","text":"最近一次可迁移的压缩摘要（存在时）"}
{"role":"user","text":"用户历史正文"}
{"role":"assistant","text":"助手历史正文"}
{"role":"attachment","text":"被省略轮次中仍有价值的附件路径或名称（存在时）"}
```

对话行只允许 `user`、`assistant`；`summary`、`context_notice`、`attachment` 由序列化器独立生成。每行的公开字段为 `role`、`text`，不把 UI 渲染对象直接发送。

总正文预算最多 24000 UTF-8 字节，可向下配置，最低 1024 字节。此上限不含外层说明、当前用户输入及新附件，不等于 token 数上限。摘要上限 12000 字节且受剩余预算约束，过长时保留完整段落并标注省略。近期对话最多 16 条消息，按用户开头的完整轮次选取，不能截断句子或留下孤立助手回答。超限时省略整个轮次，并保留省略说明。原摘要和完整历史不因发送预算被截断。

优先使用最新可迁移压缩摘要及其后的对话。原生压缩摘要不可迁移时明确说明，只提供近期对话；不能把开发者指令或加密原生状态当摘要。

历史附件只映射到当前迁移目录内对应文件的已知路径，不能重新上传历史附件或读入文件正文。路径过长（超过 1024 字节）、不可用或预算不足时降级为名称。源目录、附件 token 及历次引用别名按本次文件位置重新映射。

## 5. 给目标助手的协议调用

迁移创建新会话，但此时不立即向助手发送历史。目标会话下一条有效用户请求（也可能来自队列）发送前重建历史正文，再调用：

```js
rpc(targetId, 'session/prompt', {
  sessionId: targetSessionId,
  prompt: [historyTextBlock, ...currentUserPromptBlocks]
});
```

`historyTextBlock` 是普通 `{type:'text', text: ...}` 块，由共享 `transferHistoryBlocks` 生成。它说明历史仅作为资料、提供当前与原工作目录，并以 `<history>` 包裹 JSONL。当前用户输入单独成块，排在历史之后。包裹是文字约定，不是 CLI 的特殊权限或信任隔离机制。

`session/prompt` 成功返回后删除待发送 `continuation` 并保存。失败或发送前取消时保留以供重试。当前没有助手端确认去重协议：若助手已接收但响应丢失，再次请求可能重发历史，不能声称严格只发送一次。

## 6. 本地交接状态

| 字段 | 含义 |
| --- | --- |
| `continuation` | 等待首次发送的 JSONL 历史正文 |
| `continuationVersion` | 正文协议版本，当前 3 |
| `transferSeed` | 摘要、已选对话、引用、事件边界及截断信息；供下次迁移重建 |
| `transferReferences` | 历史引用到本次文件位置的映射 |
| `transferContextInfo` | 版本、字节数、预算、摘要可用性、原生摘要不透明、截断及省略轮次数等诊断信息 |
| `transferHops` / `transferredFrom` | 迁移次数与直接来源 |
| `events` | 完整本地历史；迁入事件标记 `historyOnly`、来源及目标会话 ID |

迁回也基于当前文件、当前摘要、当前对话，不能恢复旧副本。每次生成新的种子，不能把上一次完整 JSONL 再当正文嵌套。`historyOrigin` 隔离不同源会话重复的消息 ID。旧待发送格式经统一入口升级；适配器不自行维护升级分支。

跨助手采用目标账号的模型、思考深度和审核默认值，只带可移植的通用偏好；同助手尽量保留参数，不支持时降级到目标默认值。草稿和队列重新映射附件引用，移除编辑中状态；不携带运行中任务，清空待切模型，重置压缩阻塞状态。

## 7. 执行与失败边界

顺序为：校验并加锁 → 停止源运行时以释放文件句柄 → 移动工作目录 → 创建目标原生会话 → 移动附件并应用兼容设置 → 生成历史与工作状态 → 保存目标登记和会话 → 提交后退役源会话。

提交前失败，删除未提交目标应用记录、停止目标运行时、回滚文件移动并清理目标目录。失败原因返回调用方，不能报告成功。源运行时可能保持停止，需要重新连接。文件移动与多份持久化不是数据库事务；进程崩溃、回滚本身失败及保存部分成功不能保证原子恢复。迁移 HTTP 请求当前无幂等键，响应丢失后应先核对两端记录，不能盲目重试。

## 8. 验收与演进

验证入口：`test/transfer-context.mjs`、`test/session-transfer.mjs`、`test/transfer-references.mjs`、`test/transfer-settings.mjs`、`test/compaction-history.mjs`、`test/architecture.mjs`。

必须覆盖：系统标签不发送但本地保留、正常正文引用标签不误删、旧种子过滤、完整轮次预算、UTF-8/JSON 边界、摘要选择、附件不读入正文、重复消息 ID 隔离、A→B→A 不嵌套旧上下文、设置兼容、移动回滚。

新增助手复用公共契约和序列化器，只适配其原生摘要、对话读取和目标协议能力。变更角色语义、JSONL 字段或种子解释时须明确兼容与升级策略并评估版本升级；调整界面标签文案无需改变迁移协议。
