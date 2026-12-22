# 会话创建与运行时协议

本文说明 Fox 当前代码的调用顺序。迁移上下文格式以 [迁移协议](session-transfer-protocol.md) 为准；归档、恢复与删除以 [生命周期](session-lifecycle.md) 为准。

## 模块职责

- `server/application/connections/runtime.mjs`：代理、CLI 准备、初始化、模型目录刷新与提供商接线。
- `server/infrastructure/processes/sessions.mjs`：Kiro 配置内共享进程、会话路由、RPC、权限回复及空闲回收；不处理业务设置。
- `server/application/sessions/create.mjs`：创建设置快照、工作目录、原生会话及最终本地登记。普通新建与 /clear 共用此入口。
- `server/infrastructure/providers/codex.mjs`：把统一会话接口映射为 Codex app-server 请求。
- `server/transport/sessions.mjs`：HTTP 与迁移编排；迁移另有文件移动、历史接续和回滚要求，不等同于普通新建。

## 冷启动与热创建

| 阶段 | Kiro | Codex |
| --- | --- | --- |
| 本地准备 | 解析 CLI、代理、托管 CLI 关闭自动更新设置 | 解析 CLI、代理 |
| 运行时 | `kiro-cli acp --agent-engine=v3`，ACP initialize | `codex app-server`，initialize/initialized |
| 模型目录 | 独立 `chat --list-models` 子进程；默认模型创建不等待，明确模型等待本次刷新 | 后台 model discovery；初始化不等待目录刷新 |
| 创建 | 复用该配置的 ACP 进程，直接并发 session/new | 复用 app-server，thread/start |
| 设置 | 按能力应用模型和思考深度，已有实际值不重复设置 | 适配器映射参数，必要时更新设置 |
| 提交 | 保存目录登记、会话与实际设置，然后广播并返回 | 同左 |

热创建复用已连接配置的 ACP 进程，不重复启动或 initialize。每个账号配置独立持有进程管理器、环境和代理；不同配置不合并进程，即使登录身份相同。2026-10-30 使用实际 Kiro 2.35.1、kiro-3、Qwen 的实测确认同一进程可以并发创建与回复，详见 [并发实测](kiro-concurrency-probe.md)。

共享只发生在传输层：RPC 以请求 ID 配对，事件和权限保留 sessionId，模型设置缓存按会话保存。同会话 load 合并在途请求；不同会话创建、回复、取消不经过账号级请求队列。单次 RPC 失败不杀进程，关闭或删除会话只移除该会话的路由；共享进程退出会拒绝所有在途请求，将全部所属会话标记为断开，后续 load 重建进程并按需恢复。空闲回收检查整个进程的在途请求及待答权限，不能因其中一个会话空闲而中断其他会话。

执行与存储互斥仍由 [并发边界](concurrency.md) 定义。附件写盘、草稿和预览不占用 ACP；共享进程不引入新的账号 busy。

明确指定模型时保留目录等待和返回能力校验。目录查询自身有 20 秒超时；查询失败记日志，由原生会话返回的能力继续决定实际设置，不能将超时等同于创建失败。默认模型不需要预先选出 modelId，直接使用 CLI 默认行为。

## 如何判断耗时来源

创建阶段尚未发送用户 prompt。界面看到“创建中”并不代表模型已经开始生成。

本地可以确定 Kiro 有额外设置进程、模型查询；热创建与 Codex 一样复用现有进程。ACP initialize/session/new 内部是否访问云端以及耗时占比，不能通过 Fox 调用顺序判断。没有同环境的分阶段实测时，不应得出“Kiro 云端更慢”的结论。

排查时分开记录：运行时准备、initialize、模型目录等待、session/new 或 thread/start、设置应用、持久化。区分首次冷启动、同配置后续创建和空闲回收后重连；固定代理、账号、工作目录和外部工具配置，报告多次分布而非单次总耗时。Fox 当前没有这些阶段的生产耗时采样，不能据此给出云端与本地耗时比例。

## 兼容与清理边界

旧设置、旧会话 ID、迁移 seed 和附件引用升级属于兼容入口，不能因代码整理直接删掉。历史 UI 系统标签保留在事件中，只有迁移给模型的历史由统一角色规则过滤；不得用中文标签字符串批量删除历史。

不重复定义 ACP initialize 参数；初始化配置由 runtime 创建并传入进程管理器。创建默认模型不再等待无关目录刷新；显式模型及迁移目标的设置校验继续保留。

回归：`test/session-processes.mjs` 验证账号内进程共享、跨账号隔离、并发请求、取消和权限路由、关闭、load 合并及崩溃恢复；`test/session-create-catalog.mjs` 验证默认/显式模型的目录等待边界；`test/creation-settings.mjs` 验证设置快照；`test/architecture.mjs` 验证依赖边界。
