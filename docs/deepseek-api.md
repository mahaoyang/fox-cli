# DeepSeek 官方 API

添加配置时选择 **DeepSeek API**，填写官方 API Key，然后连接。不需要安装 CLI。编辑配置时 Key 留空表示保留；普通账号列表、状态和编辑表单不返回 Key。Key 保存在账号目录 `.deepseek/auth.json`（0600）；显式导出账号配置会包含 Key。

## 协议与请求预算

- 使用 `https://api.deepseek.com/chat/completions`，Bearer 认证，SSE 流式输出。当前官方模型目录为 `deepseek-flash`、`deepseek-v4-pro`；Flash 支持图片。
- 纯聊天一轮一次请求。使用工具时，每次工具结果回传需要下一次聊天请求，这是官方工具调用流程，不是重试。
- `reasoning_content` 与回复、工具调用一起保存，后续携带工具的请求完整回传，避免思考模式下的 400 错误。
- 用量直接取聊天流中的 `usage`；不查询 token 数，不查询上下文，不轮询模型目录。没有可靠窗口长度时不显示上下文百分比，也不据此触发自动压缩。
- 余额只在成功连接后由现有界面初始化查询一次，或用户点击刷新时调用 `GET /user/balance`；失败不重试、不阻塞聊天。显示 `total_balance` 可用总额，悬停区分 `topped_up_balance` 充值余额与 `granted_balance` 赠送余额，保留 CNY/USD 币种，不换算成积分。
- 不自动重试聊天、工具请求、余额或压缩。普通消息限流由公共队列暂停，手动继续；自动压缩失败仍按公共规则跳过。

## 会话、工具与停止

Chat Completions 是无状态 API。会话 UUID 与完整消息记录只保存在当前账号 `.deepseek/sessions/`，不会作为远端 session ID 发送。恢复会话只读取本账号记录，不发送远端恢复或发现请求。跨提供商迁移沿用公共的可携带上下文机制。

支持 `read_file`、`write_file`、`run_command` 本地工具。默认工作目录为会话目录，工具审核沿用会话“跳过审核”设置；关闭时需用户允许一次。当前不接入 MCP、远端后台任务或中途插话，忙时消息由公共队列接续。本地命令没有固定的 120 秒执行上限，前台长任务等待自然结束。会话命令启动的后台进程在外层 shell 返回后仍保留停止跟踪；Linux 下也覆盖继承命令标记的 `setsid` 脱离进程。停止会终止当前 HTTP 流、该会话本地命令与等待授权，300 毫秒后强制清理未退出的命令进程，不自动补发。回复正常结束后仍保留会话进程归属，后台任务可以跨轮继续运行；停止、关闭或删除会话以及适配器退出时清理该会话进程。进程跟踪与信号清理由独立的 command-scope 模块封装，不给长任务设置固定时长上限。进程中断后缺失的工具结果标记为结果未知，不重新执行工具。

压缩通过一次无工具的摘要请求实现；只有完整成功才替换本地上下文，失败保留原记录。切换窗口不会启动新的摘要。

## 验证

`test/deepseek.mjs` 验证流式解析、思考回传、工具授权、限流不重试、停止、压缩、余额与凭据隔离；`test/deepseek-integration.mjs` 验证账号、连接、模型和恢复链路；`test/browser/deepseek.mjs` 验证表单与查询次数。使用本地模拟接口，不产生计费请求；真实 Key 联调需另行验证。

官方依据：[首次调用](https://api-docs.deepseek.com/)、[聊天协议](https://api-docs.deepseek.com/api/create-chat-completion/)、[思考与工具回传](https://api-docs.deepseek.com/guides/thinking_mode/)、[余额](https://api-docs.deepseek.com/api/get-user-balance/)、[图片](https://api-docs.deepseek.com/guides/vision/)。
