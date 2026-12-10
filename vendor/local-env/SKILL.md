---
name: local-env
description: "Unified local toolchain, Python (uv), CUDA, and model storage rules for WSL/Linux and Windows. Use before installing, upgrading, reinstalling, or locating shared CLI tools (ffmpeg, uv, CUDA) and AI models."
---

# 本机公共环境与工具管理规范（WSL/Linux & Windows）

## 1. 统一目录与环境变量（由 Fox CLI 自动注入）

Fox CLI 启动会话时已自动注入以下环境变量，指向真实宿主用户目录（即使当前会话使用隔离 profile，也不会污染 profile 目录）：

| 变量 | WSL / Linux 默认路径 | Windows 默认路径 | 用途 |
| --- | --- | --- | --- |
| `FOX_SHARED_HOME` | `/home/<user>` | `%USERPROFILE%` | 真实宿主用户目录 |
| `FOX_SHARED_BIN` | `$FOX_SHARED_HOME/.local/bin` | `%USERPROFILE%\.local\bin` | 公共可执行文件 / 软链（已在 `PATH`） |
| `FOX_SHARED_OPT` | `$FOX_SHARED_HOME/.local/opt` | `%USERPROFILE%\.local\opt` | 独立工具包解压目录（如 `ffmpeg`） |
| `FOX_SHARED_MODELS` | `$FOX_SHARED_HOME/models` | `%USERPROFILE%\models` | 手动管理的公共模型权重目录 |
| `UV_CACHE_DIR` | `$FOX_SHARED_HOME/.cache/uv` | `%USERPROFILE%\.cache\uv` | `uv` 全局下载与构建缓存 |
| `UV_PYTHON_INSTALL_DIR` | `$FOX_SHARED_HOME/.local/share/uv/python` | `%USERPROFILE%\.local\share\uv\python` | `uv` 托管的 Python 解释器 |
| `UV_TOOL_DIR` / `UV_TOOL_BIN_DIR` | `.local/share/uv/tools` / `.local/bin` | 同左 | `uv tool install` 公共工具 |
| `HF_HOME` / `MODELSCOPE_CACHE` / `TORCH_HOME` | `$FOX_SHARED_HOME/.cache/...` | `%USERPROFILE%\.cache\...` | HuggingFace / ModelScope / PyTorch 统一缓存 |
| `CUDA_HOME` | `/usr/local/cuda`（若存在） | 已配置的 CUDA Toolkit（如有） | CUDA 工具链（`bin` 已加入 `PATH`） |

---

## 使用与维护

- 查询默认位置时查上表。实际使用或维护时，只用 `command -v <tool>`（Windows 用 `where.exe <tool>`）和相关路径核查当前状态。维护后用 `<tool> --version` 验证。
- 公共工具、独立 Python、CUDA 和模型权重放在共享位置。禁止在项目或 Fox profile 重复安装公共依赖或存放模型。项目虚拟环境可用 `uv sync` 或 `uv venv`，共享 Python 安装目录和包缓存。
- 临时脚本用 `uv run --with <pkg> python ...`，公共 CLI 用 `uv tool install <pkg>`。
- 独立工具解压到 `$FOX_SHARED_OPT/<name>-<version>`，在 `$FOX_SHARED_BIN` 放软链、shim 或可执行文件。已有维护脚本时优先复用。
- HuggingFace、ModelScope 和 PyTorch 使用各自缓存变量。手动下载的权重放在 `$FOX_SHARED_MODELS/<model-name>/`。
