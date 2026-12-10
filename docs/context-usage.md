# 上下文用量

所有用量经 `shared/policies/context-usage/` 适配，前端显示与自动压缩共用同一个已用百分比。计费累计 token、信用积分、字符长度都不能代替当前上下文。

## 原生数据优先

- 标准 ACP `session/update` 的 `usage_update.used/size`：当前已用和窗口总量，余量取 `max(0, size-used)`。这是上下文，不是会话累计消费。
- AGY 的 `session/prompt` 结果另有本轮用量。保留原生输入、输出、推理和缓存读写，附到标准 ACP 窗口快照。输入口径按 AGY 原值展示，不推算未命中输入或模型请求数。
- Kiro V3 `_meta.kiro.contextUsage.usagePercentage` / `usagePercentage`：直接采用原生百分比。详细 `breakdown.window.sizeTokens` / `breakdown.window.usagePercentage` 提供窗口大小；用百分比折算出的已用/余量标明“约”。不把 `totalChars` 当 tokens。
- Kiro 主动查询 `_kiro/session/context` 需要 `subcommand: show`。同时读取响应的 `breakdown`，不能只等待推送。请求返回时校验配置、会话和模型，避免旧请求覆盖新会话。
- Codex `thread/tokenUsage/updated.tokenUsage.last.totalTokens`：当前上下文；`modelContextWindow`：CLI 当前生效窗口，直接采用，不能再次乘 95%。不使用 `total.totalTokens`，不重复加 cached/reasoning tokens。

Codex 0.165.0 的原生终端百分比先从已用与总量中扣除固定 12,000 tokens，然后对剩余百分比四舍五入。界面已用百分比为 `100 - 原生剩余百分比`。hover 同时列出原始已用/余量/总量与原始百分比，解释两者不同的口径。窗口小于等于 12,000 时也遵守原生终端的剩余 0% 行为。

Codex 恢复会话时，token 通知可能早于 `thread/resume` 响应。适配器按原生 thread ID 暂存最新数据，在逻辑会话 ID 建立后接回，避免恢复时丢失通知。关闭/删除时清理；切换模型时作废旧模型数据。原生提供 `cacheWriteInputTokens` 时显示缓存写入。

## 模型表兜底

`model-windows.js` 单独维护按 CLI 区分的已验证有效窗口，记录校验日期和来源。Codex 表采用 0.165.0 模型目录的 `context_window × effective_context_window_percent`（当前 95%），与 API 模型最大窗口分开；Kiro 表只登记官方已明确窗口的模型。

优先级：原生窗口 → 模型表 → 未知。未知模型、Auto 路由不强行套通用上限。模型表仅补总量；已用仍需原生计数或原生百分比，没有测量就显示未知。模型表估算出的百分比加 `≈`，hover 显示来源。原生百分比本身不因 token 数量是折算值而标成估算。

零用量合法；null、负数、NaN 不作零处理。显式失效通知清除旧值，切换配置/会话、断开和新建会话也清除上下文详情。历史回放采用同一解析器且不触发自动压缩。

来源：

- [ACP Usage Updates](https://agentclientprotocol.com/protocol/v1/prompt-turn#session-usage-updates)
- [OpenAI Codex App Server](https://learn.chatgpt.com/docs/app-server)
- [Codex 0.165.0 原生百分比实现](https://github.com/openai/codex/blob/rust-v0.165.0/codex-rs/protocol/src/protocol.rs)
- 本机 Kiro 2.30.0 V3 引擎 `@kiro/agent/dist/server/acp-server.js` 的 context usage / breakdown / handleContext 实现。
- [Kiro Available Models](https://kiro.dev/docs/models/available-models/)

## 自动压缩时机

自动压缩只在成功的 AI 回复结束时触发判定。拒绝条件只有两个：上一次动作是压缩（手动、自动都算）；当前上下文在压缩限度内。其余情况不当作拒绝：用量尚未到达时等待用量更新；已有任务或压缩正在执行时等待队列完成。上下文仍超限且最近一次动作不是压缩时，插入自动压缩项。压缩后继续对话，新的 AI 回复结束会重新判定，因此仍超限时可以继续压缩。同一回复的重复完成通知只做幂等去重，不构成额外拒绝条件。输入、粘贴和会话恢复都不会单独触发压缩，也不会为此反复查询用量。

比例优先来自 CLI 的实时用量事件。打开一个尚无缓存的会话或切换模型时最多主动查询一次；最近快照按会话和模型做有界滚动缓存，切回会话直接显示缓存。自动压缩失败或结果未确认时，该压缩项跳过，队列继续；明确限流时保留当前项并暂停，用户处理后手动继续。同一回复的重复完成通知会去重；旧的压缩阻止标记和队列暂停标记不会阻止后续合格回复触发自动压缩。

Fox 发起压缩成功后会更新本地迁移恢复资料，预算为 24 KB。继续同一原生会话时由 CLI 保留压缩后的上下文，Fox 补送短挂载索引。需要迁移到新会话时才发送续接资料，发送成功后消费。资料不含附件正文。

手动 `/compact` 按原队列顺序执行。CLI 自身的内置压缩策略独立于此 UI 策略。
