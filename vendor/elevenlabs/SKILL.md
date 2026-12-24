# ElevenLabs 多账户语音合成与音频 API / MCP

ElevenLabs 提供高质量多语言 TTS、音效生成、音乐、图像/视频与声音克隆，本工具内置**MCP与直连 API 双模式 + 多账户池调度**：
- 在 **Fox CLI 设置 → 第三方服务 → ElevenLabs** 可一键切换 **MCP** 或 **API（直连）** 模式；
- 自动通过 `GET /v1/user/subscription` **自省每个账户的剩余额度、订阅状态与重置/到期时间**；
- 自动跳过已停用、凭证无效、已过期、未完成当前模式授权或额度不足的账户；
- **优先消耗过期/重置最早的可用账户**，单账户额度耗尽、OAuth 过期或限流时自动刷新令牌并故障转移到下一个账户。

## 凭据与配置

- 账户在 **Fox CLI 设置 → 第三方服务 → ElevenLabs** 中统一管理，保存于 `~/.config/elevenlabs/config.json`（或 `ELEVENLABS_CONFIG_FILE`）。
- **API 模式**：使用账户的 `api_key`（`xi-api-key`）访问 `https://api.elevenlabs.io/v1/...`。
- MCP 积分以服务端结算为准。`mcp-call --chars` 仅用于选择账户，不能据此推算实际扣费。异步生成完成后可用 `status --refresh` 核对余额。
- **MCP 模式**：使用 ElevenLabs 官方 ElevenCreative Hosted MCP（`https://api.elevenlabs.io/v1/mcp-creative`）与 OAuth 2.1 Bearer 令牌（支持浏览器一键 OAuth 授权与自动 `refresh_token` 续期）。
- **账户独立代理**：每个账户均可独立挂载 HY2 JSON 代理（通过 `sing-box` 运行，暂停或失败时自动阻止直连，不会回退直连）。
- **严禁**打印、回显或将任何 `api_key` / `access_token` / `refresh_token` / 代理密码写入仓库或项目文件。

## CLI 调用方式（推荐）

脚本与本文件在同一目录下（`<本文件所在目录>/elevenlabs_cli.mjs`），默认自动遵循设置中的 `MCP / API` 模式（也可用 `--mode mcp|api` 临时覆盖）：

```bash
# 查看当前模式（MCP / API）、所有账户额度、是否过期与调度优先级（--refresh 强制实时自省）
node <本文件所在目录>/elevenlabs_cli.mjs status --refresh

# 单段语音合成（自动按设置走 MCP 或 API，优先用过期最早的可用账户，耗尽自动切换）
node <本文件所在目录>/elevenlabs_cli.mjs tts \
  --text "你好，欢迎回来。" \
  --voice-id "<voice_id>" \
  --model eleven_multilingual_v2 \
  --format mp3_44100_128 \
  --out output.mp3

# 批量脚本合成（支持内容哈希缓存，中途跨账户自动接力）
node <本文件所在目录>/elevenlabs_cli.mjs batch \
  --script lines.json \
  --voice-id "<voice_id>" \
  --out-dir ./tts_out

# 音效生成
node <本文件所在目录>/elevenlabs_cli.mjs sfx --text "soft rain on window" --duration 5 --out rain.mp3

# 查询音色与模型
node <本文件所在目录>/elevenlabs_cli.mjs voices
node <本文件所在目录>/elevenlabs_cli.mjs models

# 直接列出并调用 ElevenLabs Hosted MCP 的任意工具（语音/音乐/音效/图像/视频/Agents）
node <本文件所在目录>/elevenlabs_cli.mjs mcp-tools
node <本文件所在目录>/elevenlabs_cli.mjs mcp-call --tool creative_generate_speech --args '{"prompt":"hello","voice_id":"...","model_id":"eleven_multilingual_v2","generations_count":1}'

# 启动本地多账户 stdio MCP 代理（对外标准 MCP，对内自动选最早过期账户并故障转移）
node <本文件所在目录>/elevenlabs_cli.mjs mcp-serve
```

## 常用模型与音质提示

- `eleven_multilingual_v2`：多语言主力模型（中文/英文自然度高）。
- `eleven_flash_v2_5` / `eleven_turbo_v2_5`：低延迟轻量模型。
- Creator 套餐 API 最高支持 `mp3_44100_192`；`pcm_44100` 需 Pro 及以上套餐。
