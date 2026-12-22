# Fox CLI Manager

支持 Kiro CLI V3 ACP、Codex App Server、Google Antigravity CLI 和 Claude Code 的本地多配置桌面管理器。每个配置使用独立的本地 profile、工作目录和 sing-box 代理出口。

## 启动

桌面应用是唯一的发行形态：安装 `release/windows/Fox CLI Setup <版本>.exe`，或在开发时运行 `npm run desktop`。后端仅由桌面应用在本机回环地址（安装版固定端口 41877）启动，不再提供浏览器访问入口。

需要 Node.js 22 或更新版本。Linux / WSL x64、ARM64 下，首次使用自动从官方稳定渠道下载 Kiro CLI、Codex 和 sing-box，无需预装或配置路径。下载需要联网，安装后可离线复用。

## 组件版本

右上角「组件」查看版本、下载进度、手动升级，或切换本地保留的版本。组件存放于 `~/.fox-cli-manager/runtimes/<组件>/<版本>/`，不使用全局 PATH 内的 CLI。

安装使用 Node 内置下载与解压，校验官方 SHA256，并检查版本和 Kiro ACP 能力后才切换。失败保留原版本；升级保留旧程序，运行中的进程继续使用旧程序，新版本在重新连接后生效。管理的 Kiro 用户配置关闭 CLI 自更新，避免绕过版本选择。高级设置仍可指定自定义程序路径，此时由用户管理该程序。

回退列表仅含本机安装并通过启动检查的版本；首次安装没有旧版本可回退。启动检查不等于对上游所有功能或安全性的保证。回退只切换程序，不回退账号数据库或会话格式；上游不兼容的数据迁移仍可能影响降级。

## Kiro 登录

创建配置后选择“获取登录链接”。管理器会运行 `kiro-cli login --use-device-flow`，并把 CLI 返回的 URL 和验证码显示在页面中。可复制到任意浏览器完成授权；授权状态保存在该配置独立的 profile 下。成功登录后，启动配置会运行：

```sh
kiro-cli acp --agent-engine=v3
```

ACP 由本地 Node 服务经 stdin/stdout 驱动。连接进程在配置工作根目录启动；每个会话的实际工作目录通过 ACP 的 `session/new.cwd` 传入。

默认目录结构（WSL 运行环境位于 `~/.fox-cli-manager`）：

```text
profiles/<配置ID>/             # 独立用户目录及登录状态
  workspace/                  # 配置工作根目录
    sessions/<唯一ID>/        # 每次新会话自动创建
```

在“新建会话”中留空即自动建目录；填写现有路径则直接使用该目录，支持 `~`。结束会话保留目录及文件。账号设置中不再指定项目目录。“复制 CLI 命令”提供 `cd -- '会话目录' && env HOME=... kiro-cli`，在终端进入相同目录并使用对应账号环境。

## Google Antigravity CLI

1. 在运行 Fox 后端的系统中安装 [Google Antigravity CLI](https://antigravity.google/docs/cli/install/)，确认 `agy --version` 可用。
2. 在 Fox 中添加配置并选择 **Antigravity**。打开该配置的「账号与代理」，点击「复制终端登录命令」，在同一运行环境的终端粘贴执行。
3. 完成 Google 登录后，回到 Fox 点击「连接」，然后新建会话。

Fox 通过 `agy acp` 处理会话，使用配置目录作为该进程的 HOME。配置导出包含 Fox 设置和代理信息，恢复后需在终端重新登录。Windows 下若后端运行在 WSL，请在对应的 WSL 发行版里安装和登录。

## Claude Code

在「添加配置」里选择「Claude Code」。Fox 优先使用运行时管理器中的 Claude Code，也可以使用后端系统已安装的 `claude`。首次使用，在「账号与代理」配置节点并刷新出口 IP，然后点「复制终端登录命令」，在后端所在系统运行 `claude auth login` 并完成 Anthropic 授权。

每个配置使用独立的 Claude Code 配置目录。终端登录命令和 Fox 会话进程使用同一个配置代理，授权浏览器需另行配置代理才能使用同一出口。Fox 支持新建、取消、归档、恢复和永久删除其管理的 Claude Code 会话。

## 代理

在配置代理设置中粘贴 sing-box 支持的 `hy2://` / `hysteria2://` 或 `ss://` 分享链接。启动时，管理器会为这个配置生成本地 mixed 入站并启动 sing-box，然后仅向该配置的 CLI 进程注入 `HTTP_PROXY`、`HTTPS_PROXY` 和 `ALL_PROXY`。配置文件和登录数据位于对应版本的数据目录下，权限限制为当前用户。

## 当前边界

- slash 命令列表和模式从 ACP 能力协商中读取；`/help`、`/clear` 和 `/mode` 由客户端处理，其他命令按文本经 `session/prompt` 发送。
- 每份 Kiro 配置长期保存独立的登录状态、自动工作根目录、CLI 路径及代理。连接 ACP 不会自动创建会话。
- 一份配置下可新建、切换、结束多个临时会话；结束会话不会删除配置或退出账号。管理器持久化会话记录，断开或重启后保留列表，选择会话自动恢复；“历史”可查询 CLI 持久化的其他会话。
- 多个配置可以同时连接；同一配置共用一个 ACP 进程和代理出口。工具权限使用项目主题弹窗；启用“跳过审核”时按会话自动批准。
- 配置数据由当前操作系统用户本地保存；此版本适用于可信任的本机环境，不提供远程登录或多用户隔离。
- 代理支持常见分享链接参数；若服务端要求额外的特殊传输选项，需后续扩展为完整 sing-box 配置编辑。

## 代码结构

本机进程、存储和协议逻辑在 Node 服务中，界面使用独立模块；Electron 负责窗口、目录桥接和运行环境选择，复用同一服务。

## 功能检查（2026-10-27）

发布时只运行 `npm test`，检查桌面运行环境、首页启动隔离和会话执行。

手动运行 `npm run test:full`，使用临时数据目录和模拟 CLI/代理检查配置隔离、会话切换和回放、ACP 崩溃、SS/hy2 配置、登录代理注入和配置重启保留，不访问现有账号。安装测试浏览器后运行 `npm run test:browser` 检查浏览器交互（首次可用 `npx playwright install chromium`）。浏览器测试仅手动运行。已有 Chromium 可通过 `FOX_CHROMIUM_PATH` 指定。`FOX_DATA_DIR` 可覆盖数据目录。
常规测试默认最多并行运行 4 组，浏览器测试最多并行运行 2 组。组内按顺序执行，浏览器复用 Chromium，每项使用独立上下文。资源紧张或排查时序问题时，可用 `FOX_TEST_JOBS=1 npm run test:full` 或 `FOX_TEST_JOBS=1 npm run test:browser` 串行执行。每组结束时显示实际耗时、各组耗时之和及最慢的 5 项。

本次检查：加入 Chromium 浏览器交互后共 89 项断言通过。真实本机 Kiro CLI 2.30.0 支持 V3 引擎，设备登录能返回 URL；已验证从本机 `.kiro` 连同 CLI 登录数据导入后，真实 ACP 初始化和会话创建成功；未发送真实模型 prompt。本机缺少 sing-box，未验证真实代理出口。

当前已实现生成取消、队列继续、能力协商、连接并发保护、权限确认、代理配置校验与出口检测。Google/GitHub 指定登录不受本机 Kiro CLI 支持，提供 Builder ID 和组织设备登录。推理强度与特殊扩展按 CLI 实际公布的能力开放。

### 模型与上下文压缩

输入 `/model` 或在命令菜单点击它，选择当前会话的模型；也可输入 `/model <模型 ID>`。模型选项来自 `session/new.configOptions` 与 `config_option_update`，按会话保存，不硬编码账号可用列表。通过 V3 `session/set_config_option` 切换，服务端校验当前列表。

`/compact` 调用协商公布的 `_kiro/session/compact`；未公布时菜单不展示，直接输入会提示不支持。不会作为普通 prompt 发送。

本机 Kiro 2.30.0 V3 实测获取 22 个模型选项、设置当前模型、空会话 compact 均成功。完整长对话压缩效果尚未验证。


### 积分与上下文

输入框底部显示套餐剩余积分、当前会话上下文占用。积分通过 `_kiro/account/getUsage` 读取，连接、回复结束、每分钟及点击时刷新；悬停查看已用、额度和重置日期。存在奖励或加购额度时标为“套餐余量”，额外额度保留在提示中，不混算。接口失败显示“—”，点击可重试。本机 2.30.0 未公布该方法但实测可调用，因此对该只读接口进行运行时探测。

Kiro 对被中断的回复和上下文压缩不返回积分。服务端在这两类任务开始和结束时各读取一次 `_kiro/account/getUsage`，用已用积分的差值估算，显示为“已用 约 x 积分”，并随会话保存、刷新后保留。同账户有其他任务重叠、读取失败、差值不为正，或 CLI 随后补发了正式用量时，不显示估算。会话顶部的累计包含这些估算值，此时同样标注“约”。

上下文使用 `session_info_update._meta.kiro` 的 `context_usage.usagePercentage`，按会话隔离，刷新重放恢复。新建、切换、压缩后通过已协商的 `_kiro/session/context` 主动触发最新上报；尚无数据时显示“—”。百分比来自 Kiro，不按消息长度估算。真实 CLI 积分查询与上下文通知已验证；69 项自动检查通过，含浏览器显示、恢复及会话隔离。

### 历史恢复与清理

连接后点击“历史”，通过 ACP `session/list` 查询当前配置的历史，点击“恢复”使用 `session/load` 回放并继续。恢复前确认 ID 仍存在，避免 Kiro 对不存在的 ID 创建替代会话。按配置隔离，重启服务后仍可恢复。

“结束会话”调用 `session/close`，释放已加载状态并保留历史及文件。“删除”先关闭已加载会话，再调用 `session/delete`；`/clear` 创建新会话后也会立即删除旧的本项目 CLI 会话。两者的原生删除失败都会进入待回收队列并在后续清理重试；导入的原生会话不由本项目删除。删除需要在界面确认；可勾选清理自动工作目录及全部文件。目录删除权限由会话管理区域的真实路径决定；区域外目录、路径改变的目录及其他会话仍在使用的目录均保留。

真实 Kiro CLI 2.30.0 已验证：跨工作目录历史查询、关闭、ACP 重启后恢复、删除确认、自动目录清理及删除后拒绝恢复。该检查未发送模型 prompt；历史正文回放由模拟 ACP 和 Chromium 测试覆盖。

删除配置会先停止 ACP、登录和代理进程，再永久删除该配置的专属用户目录（含登录、设置、历史及自动工作区），并移除配置记录。导入来源与用户指定的外部项目目录保留。对话顶部的“工作区”和“会话目录”可直接打开目录，WSL 下使用 Windows 文件资源管理器。

顶部“清理残留”一键删除 profiles 下无配置记录或旧版已归档配置的遗留目录，并移除旧归档记录。保留现有配置、正在导入的目录及运行中的配置；不会扫描或删除外部项目目录，也不会跟随符号链接删除目标。

会话目录删除采用文件区域边界：每个配置的 `~/.fox-cli-manager/profiles/<id>/workspace/sessions/` 子树是会话可清理区，根目录本身不可删除。权限不依赖登记记录；手动指定到该区域的子目录也可清理。外部目录仍可作为会话工作目录读写，但删除会话时禁止删除其文件，强制请求清理返回 403。真实路径解析拦截指向外部的符号链接，共用目录保留。

## 停止与中途插话

停止按钮或输入框内的 Esc 发送 `session/cancel` 通知。管理器继续接收尾部更新，等原 `session/prompt` 返回后释放当前轮次；已生成内容和会话保留，不拼接或重发旧消息。停止会暂停队列，已发出的任务不会重新入队。点击队列运行按钮继续尚未发送的任务。

Enter 在空闲时发送，当前任务执行中或已有待处理消息时追加到会话队尾。Shift+Enter 换行。会话完成以原 prompt 响应为准，不以文本流停顿或 turn_end 通知为准。

协议依据：https://kiro.dev/docs/cli/v3/acp-migration/ 、https://agentclientprotocol.com/protocol/prompt-turn

## 代码结构与维护

- `server.mjs`：HTTP 路由、运行进程与会话生命周期的编排。
- `server/bootstrap/acp.mjs`：JSON-RPC 请求、通知、权限和更新分发。
- `server/infrastructure/files/profiles.mjs`：配置导入、用户目录、会话目录登记与删除沙箱；目录清理统一经过这里。
- `server/application/profiles/login-actions.mjs`：登录暂存、凭据事务提交；取消或失败保留旧凭据。
- `server/infrastructure/network/proxy.mjs`、`server/infrastructure/network/proxy-tools.mjs`：SS/HY2 解析、代理节点与出口检测。
- `server/transport/http.mjs`：JSON 响应、请求体与静态资源类型。
- `public/app.js`：组装功能模块并启动界面。
- `public/core/`、`public/ui/`：请求、状态与事件；通用控件、提示和样式。
- `public/features/`：导航、对话、输入、历史、模型、账户、会话和设置。
- `public/components/`：可选组件。目录约定见 [整体架构](docs/architecture.md)。
- `public/ui/markdown.js`：ACP 内容格式化、Markdown 清洗与长输出折叠。
- `server/infrastructure/providers/runtimes.mjs`、`server/infrastructure/providers/simulation.mjs`：运行时版本管理与模拟 ACP。

模块通过显式参数接收状态与回调，不复制全局状态。入口负责初始化和加载；公共 DOM、转义、API 请求与提示复用 `ui/dom.js`。新增删除路径应复用现有沙箱校验，不能仅凭前端勾选判断权限。

运行 `npm run test:full` 检查运行时、ACP 集成、模拟、自动压缩、压缩队列和草稿持久化。集成测试使用隔离的数据目录与模拟 CLI，不操作正式账号。

连接按需自动建立：选择已有会话、创建会话或首次发送时启动 Kiro；失败时显示“重试连接”。切换配置后，后台空闲 60 秒回收；页面关闭或刷新有 30 秒重连宽限，其他仍打开该配置的页面会继续保活。回复或压缩期间暂缓回收，任务结束后重新计算空闲时间。会话快照保存在数据目录的 `sessions.json`，回收进程不删除配置或会话文件。

Linux/WSL 下 Kiro、登录和 sing-box 都使用独立进程组，停止时清理组内工具进程。独立守护进程处理后端被强制终止的清理，启动时按 PID 和进程创建标识核对残留记录。测试可用 `FOX_IDLE_MS`、`FOX_GRACE_MS` 调整回收时间。

## Windows 桌面版

默认打包目标为 Windows x64 NSIS 安装包。Windows 终端运行 `npm run build`（等同于 `npm run build:win`）；在 WSL 中也可用 Windows fnm 的 `node.exe scripts/build-windows.mjs` 打包。需要 Windows x64 Node.js/npm 和 WSL 中的 Linux Node.js、`strip` 与 `ffmpeg`。产物为 `release/windows/Fox CLI Setup <版本>.exe`。构建时会把图标转为传统 DIB 帧，并检查应用和安装器的图标资源。环境说明见 [Windows 桌面版构建](docs/windows-build.md)。
构建依次清空并生成 `.desktop/backend` → electron-builder 生成 Windows 应用及 NSIS 安装包 → 校验最终资源。仅分发 Setup exe，不分发 win-unpacked 或历史 zip。
安装资源固定为 `resources/app.asar`（Electron 启动器）和 `resources/backend/`（应用代码及 node-linux），后端不得再嵌套一层 backend。Windows 原生后端使用 Electron 自带 Node；WSL 后端使用包内 Linux Node。
安装后从开始菜单或桌面打开。默认 WSL；未检测到可用发行版时自动选择 Windows 原生。设置 → 运行环境可切换并重启，无需另装 Node。
WSL 探测使用系统 wsl.exe、UTF-16 发行版列表及独立可执行性检查；优先默认发行版，过滤 Docker/Rancher 内部环境。不写死发行版名、用户或安装路径。当前 x64 包需要 x86_64 且支持内置 Linux Node 的发行版（建议 Ubuntu 22.04/24.04 或 Debian 12）。
安装包仅包含 Electron、WSL 专用 Linux Node 和应用代码，不包含开发依赖、测试及 npm 缓存。
覆盖安装或重装时，安装器自动卸载已登记的上一版，再写入新版，清理旧程序文件、快捷方式及安装登记；不清理 Windows/WSL 的用户配置、账号、会话、工作区或用户下载的 CLI 版本。卸载也默认保留用户数据。不扫描或删除无法确认归属的其他目录。
Kiro/sing-box 从官方稳定渠道下载并校验，设置页支持升级和回退。
Windows 原生数据保存于 Windows 用户目录 `.fox-cli-manager`；WSL 模式保存在所选发行版用户目录下。数据分别保存，切换不自动迁移。
目录支持原生选择、拖入真实路径及粘贴，不上传或遍历源文件。
外部目录可读写，会话删除不能删除管理区域以外的目录。
关闭窗口保存会话并回收 ACP、代理及工具子进程。
草稿、队列和自动压缩设置跟随配置/会话保存在后端，同一后端数据共享；主题、布局及导航位置由桌面窗口保存。
开发桌面窗口使用 `npm run desktop`。Windows 打包由 Windows x64 Node.js 执行 electron-builder；从 WSL 调用时，脚本会通过 `wslpath` 识别 UNC 工作目录，并在当前 Linux 发行版准备后端运行时和 Windows 图标。
安装版固定使用 41877，并保留 `~/.fox-cli-manager` 作为 WSL 数据目录，覆盖安装不会更换原有配置。直接运行后端（测试、工具）必须设置 `FOX_DATA_DIR`。WSL 已选中但资源无法执行时明确报错，不静默切换运行环境。启动诊断保存在 Windows `%APPDATA%/fox-cli-manager/startup.log`。

代码职责：`electron/` 负责 Windows 窗口、原生目录桥接和后端生命周期；
`server/` 负责 ACP、配置沙箱、进程、登录、HTTP 及原子存储；
`server/infrastructure/files/paths.mjs` 统一目录规范化；`public/core/resource-state.js` 统一配置/会话状态的保存，`public/core/preferences.js` 保存浏览器界面偏好，`public/features/settings/form-defaults.js` 保存应用默认值。
Kiro 品牌图标来源：https://kiro.dev/icon.svg 。

对话历史首次仅渲染约三屏（估算 60–150 行），接近顶部时分批展开更早消息，显示呼吸加载提示并保持视口位置。
目前 ACP 恢复历史仍由 Kiro 回放，管理器保留完整事件；懒加载裁剪的是前端 Markdown/DOM 工作，并不截断会话数据。
同一数据目录只允许一个新版本后端持有存储锁；异常退出后的过期锁自动回收。

## CCR

CCR 提供 Codex 和 Claude 两条 API 路由。普通 API Key 转发模式只需要运行 CCR 服务。若 CCR 启用了依赖 Codex App Server 的 OAuth 中继，CCR 服务端还需要 Codex 可执行文件。

在 Fox CLI 添加配置时选择「CCR 客户端」，填入 CCR 服务根地址和 API Key。新建会话时选择模型，Fox 会按模型启动 Codex App Server 或 Claude Code，使用专属配置目录和子进程环境。Codex 和 Claude Code 都由 Fox 的运行时管理器按需安装，可在「运行时」中管理版本。CCR 会话内可以切换 Codex 和 Claude 模型。Fox 保留同一聊天记录，两个客户端各自保留对话上下文。旧版 CCR 直连会话的聊天记录仍可查看，请新建客户端会话继续。

Claude Code 在普通会话中按自身非交互权限规则执行工具，开启「信任所有工具」时使用 Claude Code 的信任权限模式。

也可以使用原生 Codex 会话。创建 Codex 配置，将下面的内容写入该配置的 `config.toml`，并在同一配置的 `auth.json` 中设置 `{"OPENAI_API_KEY":"<CCR API Key>"}`。地址示例使用本机 CCR，远程部署时替换为实际 HTTPS 地址。Fox CLI 可自动下载本地 Codex 运行时。

```toml
model_provider = "ccr"

[model_providers.ccr]
name = "CCR"
base_url = "http://127.0.0.1:3000/api/openai"
wire_api = "responses"
requires_openai_auth = true
```

如需使用原生 Claude Code，可通过独立的 `claude` 客户端连接。在启动它的环境中设置 `ANTHROPIC_BASE_URL=http://127.0.0.1:3000/api/anthropic` 和 `ANTHROPIC_AUTH_TOKEN=<CCR API Key>`，远程部署时相应替换地址。

## Codex

创建配置时选择 Codex。目录导入支持用户目录或 `.codex`，仅复制 `auth.json`、`config.toml`、`AGENTS.md` 和 `rules`，不复制历史与缓存。各配置独立使用 `CODEX_HOME`，凭据存储强制使用文件，避免系统钥匙串串号。

获取登录链接采用设备码登录，显示链接和验证码。账号须允许设备码登录；在临时独立目录授权成功后才替换原凭据，取消或失败保留旧账号。也可导入已有登录。

通信采用官方推荐的 `codex app-server --listen stdio://`，独立 JSON Lines 适配器，不套用 Kiro ACP 协议。共享界面消费统一的消息、工具、上下文与压缩状态；每种 CLI 的协议和登录实现在 `server/infrastructure/providers/`，能力与图标目录在 `shared/policies/providers.js`。

支持动态模型列表、模型选择与恢复、线程历史、恢复与永久删除、流式 Markdown、思考与工具输出、Enter 插话、停止、额度窗口和上下文百分比。额度按 Codex 返回的窗口显示剩余比例，不转换成 Kiro 积分倍率。模型列表来自当前 CLI，具体可用性取决于账号。

`turn/start` 应答仅代表受理；收到 `turn/completed` 的终态后才推进队列。完整消息快照与已流式内容去重。压缩需要完成轮次及 `contextCompaction` 项确认，避免把空应答当成功。断线会终止等待；对遗漏结束通知的情况每 30 秒读线程核对。空线程首次发送前可能尚未落盘，恢复时仅对无消息的空线程重建并保留管理器会话标识。工具审核与补充问题使用本项目弹窗；其他未实现的服务端扩展请求明确返回错误。

验证使用 Codex 0.164.0：真实程序握手、模型列表、线程创建、空线程恢复和删除，以及官方安装包下载、SHA256 校验和运行能力检查。自动测试另覆盖流式快照去重、插话、停止、失败、断线、压缩确认、登录取消、凭据保留和后端 API。设备码登录最终授权及付费模型推理需要用户账号，不在自动测试中执行。

参考：[官方 App Server 文档](https://learn.chatgpt.com/docs/app-server)；[官方源代码与协议](https://github.com/openai/codex/tree/main/codex-rs/app-server-protocol)。同时核对社区报告的[压缩后结束通知遗漏](https://github.com/openai/codex/issues/28495)、[进程断开后的等待](https://github.com/openai/codex-plugin-cc/issues/598)和[消息完成后轮次仍可能失败](https://github.com/openai/codex/issues/53760)，据此处理结束与错误状态。协议字段以安装版本生成的 schema 为准；不保证不同 CLI 版本具有全部扩展能力。

### 状态存储边界

- 配置自身：登录、代理、测试模式等以配置实际数据为准，不读取浏览器开关；测试模式创建后不可修改。
- 会话自身：输入草稿、任务队列、自动压缩开关、阈值、防重复压缩标记随 `sessions.json` 保存；未建立会话的草稿保存在配置 `workState`。删除所属对象同时删除状态，不影响外部工作目录。
- 应用默认值：新建配置的测试模式、新建会话的跳过审核、删除会话的文件清理默认值保存在后端 `defaults.json`；拨动即保存，且只影响之后的表单，不覆盖既有配置/会话。首次默认分别为关闭、开启、开启。
- 浏览器界面偏好：仅 `fox:ui:*`，包括主题、侧栏收起、会话导航位置、消息缩进及队列折叠。
- 运行中的回复、压缩计时、编辑焦点等是运行态，不把浏览器记忆当作 CLI 的实际状态；切换会话不继承上一会话的队列运行许可。

首次升级仅迁移仍存在对象的旧草稿、队列及压缩锁；后端已有值优先。保存成功后清除旧浏览器副本和无主键。旧全局压缩开关、阈值及浏览器表单开关没有明确所属对象，清除后使用各作用域默认值，不传播到所有配置/会话。

Codex 配置图标使用 OpenAI 结形标识（[Simple Icons v13 OpenAI SVG](https://github.com/simple-icons/simple-icons/blob/13.0.0/icons/openai.svg)），仅做主题色与透明度适配，无外部底板或边框。

程序升级入口位于「设置」最顶部，与 CLI 组件升级分开。Windows x64 安装版默认开启「自动更新」，后台检查并下载，校验通过后在下次完整退出并启动时自动安装，安装完成自动重新打开。距上次版本更新不足 7 天时不自动检查、下载或安装，手动升级不受限。关闭开关后可继续手动升级。点击「检查更新」读取 `mahaoyang/fox-cli` 的最新正式 GitHub Release。Windows x64 安装版可下载并校验安装包，然后退出并启动覆盖安装；浏览器和开发版提供发布页入口。升级保留账号、代理、历史与运行组件数据，请先结束当前任务。

发布正式版本时，在 WSL 的 `main` 分支运行 `npm version X.Y.Z --no-git-tag-version` 更新版本，提交后执行 `bash scripts/release-windows.sh`。可传入发布说明文件作为第一个参数，并通过 `FOX_WINDOWS_NODE` 指定 Windows x64 Node.js。脚本只自动运行三项快速测试（`npm test`），随后构建并验证 Windows 安装包，推送对应提交和附注标签 `vX.Y.Z`，上传到 GitHub 草稿，核对 SHA256 和大小后标记为最新版。草稿上传中断时可以用同一提交重试，已发布版本需递增版本号。客户端依赖 GitHub 提供的 SHA256 校验安装包。

### DeepSeek 官方 API

添加配置时选择 DeepSeek API 并填写 API Key，无需安装 CLI。支持流式聊天、思考输出、本地工具授权、停止及摘要压缩。余额在连接后初始化一次，也可手动刷新；聊天不附带余额或上下文查询。详见 [DeepSeek 接入与请求规则](docs/deepseek-api.md)。
