# 上下文用量

所有用量经 `shared/policies/context-usage/` 适配，前端显示与自动压缩共用同一个已用百分比。计费累计 token、信用积分、字符长度都不能代替当前上下文。

## 原生数据优先

- 标准 ACP `session/update` 的 `usage_update.used/size`：当前已用和窗口总量，余量取 `max(0, size-used)`。这是上下文，不是会话累计消费。
- Kiro V3 `_meta.kiro.contextUsage.usagePercentage` / `usagePercentage`：直接采用原生百分比。详细 `breakdown.window.sizeTokens` / `breakdown.window.usagePercentage` 提供窗口大小；用百分比折算出的已用/余量标明“约”。不把 `totalChars` 当 tokens。
- Kiro 主动查询 `_kiro/session/context` 需要 `subcommand: show`。同时读取响应的 `breakdown`，不能只等待推送。请求返回时校验配置、会话和模型，避免旧请求覆盖新会话。
- Codex `thread/tokenUsage/updated.tokenUsage.last.totalTokens`：当前上下文；`modelContextWindow`：CLI 当前生效窗口，直接采用，不能再次乘 95%。不使用 `total.totalTokens`，不重复加 cached/reasoning tokens。

Codex 0.165.0 的原生终端百分比先从已用与总量中扣除固定 12,000 tokens，然后对剩余百分比四舍五入。界面已用百分比为 `100 - 原生剩余百分比`。hover 同时列出原始已用/余量/总量与原始百分比，解释两者不同的口径。窗口小于等于 12,000 时也遵守原生终端的剩余 0% 行为。

Codex 恢复会话时，token 通知可能早于 `thread/resume` 响应。适配器按原生 thread ID 暂存最新数据，在逻辑会话 ID 建立后接回，避免恢复时丢失通知。关闭/删除时清理；切换模型时作废旧模型数据。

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

自动压缩仅由回复结束后，用户在当前输入框输入、粘贴或插入附件产生的非空编辑触发。中文输入等待组合输入完成。达到阈值、已启用自动压缩、会话空闲且没有待执行队列时立即开始，利用用户编辑时间完成压缩。

用量通知、回复完成、历史回放、切换会话、恢复草稿、修改设置及提交消息均不触发自动压缩。回复中输入不会预约一次延迟压缩，回复完成后需再次编辑才触发。没有编辑就不压缩，避免为废弃会话消耗资源。

`public/features/composer/auto-compact.js` 统一管理编辑入口和异步去重；压缩服务与现有会话任务锁负责执行及每轮限次。发送队列只等待已经开始的压缩，不再在 prompt 前查询用量或补做自动压缩；手动 `/compact` 继续按原队列顺序执行。若压缩尚未结束时发送，消息入队，压缩成功后接续执行。CLI 自身的内置压缩策略独立于此 UI 策略。
