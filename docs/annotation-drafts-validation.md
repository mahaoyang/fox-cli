# 批注重构验证记录

日期：2026-11-09。对照基线：`9732cb2`。

本次相关验证通过：

- `node test/annotation-drafts.mjs`：结构化草稿、不可变快照、字段顺序无关比较、重复提交保护、重试身份、旧 token 迁移、服务端持久化、账号迁移、新会话归属、延迟清理。
- `node test/steering-submit.mjs`：插话去重、失败恢复、延迟确认、跨会话隔离及排队回退。测试夹具补齐历史记录和草稿事务依赖。
- `node test/chat-storage.mjs`、`node test/flow-cites.mjs`：正文草稿与协议兼容。
- 浏览器 `flow-cite-input.mjs`：首字、连续数字、真实 Chromium 中文 IME、独立撤销、图刷新、跨会话隔离、编辑/移除、实时调整失败与发送期间修改。
- 浏览器 `annotation-send.mjs`：真实应用中的发送失败保留、延迟成功期间修改、刷新恢复、成功消费、旧 token 迁移、仅批注排队持久化。
- 浏览器 `prompt-editor-history.mjs`、`composer-focus-app.mjs`、`flow-offline-aliases.mjs`：正文撤销与焦点、框图离线显示回归。

浏览器环境：Playwright，Chromium 1254，Linux。未进行 Windows 原生输入法人工验收。

顶层 97 项测试逐项执行，95 项通过，2 项失败。以下失败在 `git archive 9732cb2` 的干净基线中同样复现，不能标记为全量通过：

1. `test/fox-live-delivery.mjs:34`：期望 RPC 调用 3 次，实际 4 次；服务端实时投递既有断言失败。
2. `test/prompt-history-store.mjs:14`：旧测试请求缺少必需的 sessionId，抛出“会话不能为空”。

本次没有改动这两个测试或其被测实现。打包使用提交后的干净副本，排除工作区中已有的权限设置与压缩参数修改。
