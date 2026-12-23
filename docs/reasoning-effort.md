# 模型与思维深度

输入框模型右侧的 `· 深度` 可单独点击选择。可选档位随当前模型变化。

- Codex：使用 App Server `model/list` 返回的 `supportedReasoningEfforts` 和 `defaultReasoningEffort`，通过 `turn/start.effort` 发送。模型发现不阻塞连接；返回后更新列表。不在本项目复制一份容易过时的 Codex 支持表。
- Kiro V3：使用会话 `configOptions` 中 `thought_level` 类别（兼容 effort/reasoning/thinking 命名）的选项，通过 `session/set_config_option` 的原始 `configId` 和值更新。以切换模型后 CLI 返回的新配置选项为准，不通过提示词冒充深度调节。
- CLI 未声明支持时不显示可调入口，内部 `default` 不作为深度档位。

## 速度（正常 / 快速）

思考深度右侧的「正 / 快」（正常 / 快速）只作用于当前会话；新会话一律从正常开始，不写入工具或配置模板，也不随跨 CLI 交接或 `/clear` 带走。会话重连后恢复原选择；换到不支持的模型时回到正常。

- Codex：可选项来自 `model/list` 的 `serviceTiers`，通过 `thread/start`、`turn/start` 的 `serviceTier` 发送。正常显式发送 `default`，避免继承终端 `/fast` 写进 `config.toml` 的选择。
- Claude Code：仅对目录标记 `supportsFastMode` 的模型显示，快速时以 `--settings '{"fastMode":true}'` 启动会话进程。订阅账号的快速用量从额外用量扣费。
- CCR、Kiro、DeepSeek、Antigravity：未提供此选项，不显示入口。

## 保存层级

工具 CLI 默认 → 创建配置时复制 → 创建会话时复制。保存位置均为后端已有设置/会话存储，不使用 localStorage。父级后续变化不影响已经创建的子级。

工具和配置的 `settings.reasoningEffort` 是新建模板，空字符串表示 CLI 默认。模板档位仅在模型支持时应用，否则沿用模型默认。实际选中值保存在会话 `session.configOptions`，用户在输入框选择时同时更新当前会话设置。重连先恢复模型，再恢复该模型支持的其他配置；归档保留，恢复继续使用，永久删除随会话删除。

未知新档位保留 CLI 原始名称；本项目只维护中文标签，不替 CLI 推断能力。

资料：
- https://learn.chatgpt.com/docs/app-server
- https://kiro.dev/docs/models/effort/
- https://kiro.dev/docs/cli/acp/

无账号验证：`node test/codex.mjs`、`node test/creation-settings.mjs`、`node test/browser/reasoning.mjs`（需 Playwright/Chromium）。覆盖协议实际参数、不同模型支持集、非法档位、模板独立、刷新和重连。真实账号端模型行为仍需账号验证。
