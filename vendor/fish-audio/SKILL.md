# Fish Audio TTS

Fish Audio 提供高质量多语言语音合成与声音克隆。

## 凭据与配置

- API Key 由 Fox CLI 设置 → 第三方服务 → **Fish Audio** 统一管理，保存于 `~/.config/fish-audio/config.json`（或 `FISH_AUDIO_CONFIG_FILE` 指定路径）。
- Fox CLI 启动会话时会自动注入 `FISH_AUDIO_CONFIG_FILE` 与 `FISH_AUDIO_API_KEY`。
- 请**不要**将 Key 写入项目文件或频道配置；在 Fox 设置中可直接覆盖保存新 Key。

## 在 `video-studio` 中调用

```bash
python3 /home/ha/workspace/video-studio/pipelines/audio-subs/fish_tts.py \
  --text "你好，欢迎回来。" \
  --reference-id "<频道音色ID>" \
  --out output.mp3
```

支持批量脚本 JSON/文本输入、按内容哈希缓存（改稿仅重生成改动段落）以及 HTTP 401/403 鉴权失败提示。
