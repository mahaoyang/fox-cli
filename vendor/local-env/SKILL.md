---
name: local-env
description: "Unified local toolchain, Python (uv), CUDA, and model storage rules for WSL/Linux and Windows. Use before installing, upgrading, reinstalling, or locating shared CLI tools (ffmpeg, uv, CUDA) and AI models."
---

# 本机公共环境与工具管理规范（WSL/Linux & Windows）

所有 Agent 共享同一套本机工具链、Python（`uv`）环境与模型目录，**禁止各 Agent 往自己的 profile 目录或项目目录里重复安装工具、运行环境或下载大模型**。

> 注意：不要假设本机工具和模型清单是固定不变的——日常会临时维护、重装或修改。**每次使用或维护前，按需动态探测即可（低频 IO，永远以磁盘现状为准）。**

---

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
| `CUDA_HOME` | `/usr/local/cuda`（若存在） | 系统 CUDA Toolkit | CUDA 工具链（`bin` 已加入 `PATH`） |

---

## 2. 硬性规则（必须遵守）

1. **先动态探测，再决定是否安装**
   - WSL / Linux：
     ```bash
     command -v ffmpeg ffprobe uv python3 nvcc nvidia-smi
     ls -la "$FOX_SHARED_BIN"
     ls -la "$FOX_SHARED_MODELS"
     ```
   - Windows (PowerShell)：
     ```powershell
     where.exe ffmpeg uv python nvcc nvidia-smi
     Get-ChildItem "$env:FOX_SHARED_BIN"
     Get-ChildItem "$env:FOX_SHARED_MODELS"
     ```
2. **禁止在 profile 目录或项目目录乱装重型依赖**
   - 严禁把 `ffmpeg`、独立 Python、Conda/Miniconda、CUDA Toolkit 或大模型权重下载到 `~/.fox-cli-manager/profiles/...` 或当前代码仓库内。
3. **Python 统一使用 `uv`**
   - 临时脚本：`uv run --with <pkg> python ...`
   - 公共 CLI 工具：`uv tool install <pkg>`（自动落到 `$UV_TOOL_DIR` 并在 `$FOX_SHARED_BIN` 暴露命令）
   - 项目虚拟环境：`uv sync` / `uv venv`（解释器与包缓存自动复用公共 `UV_PYTHON_INSTALL_DIR` 与 `UV_CACHE_DIR`，不重复下载）
4. **独立二进制工具统一放 `$FOX_SHARED_OPT` + 链接到 `$FOX_SHARED_BIN`**
   - 例如维护/重装 `ffmpeg` 时，解压到 `$FOX_SHARED_OPT/<name>-<version>`，再将可执行文件软链（WSL/Linux）或 shim/复制（Windows）到 `$FOX_SHARED_BIN`。
   - 若 `$FOX_SHARED_BIN` 中已有维护脚本（如 `update-ffmpeg-gpu`），优先复用该脚本。
5. **模型权重统一放公共模型库**
   - 通过 HuggingFace / ModelScope / PyTorch 拉取的模型会自动进入 `HF_HOME` / `MODELSCOPE_CACHE` / `TORCH_HOME`。
   - 手动下载的 GGUF / ONNX / Safetensors / Whisper 等模型统一放在 `$FOX_SHARED_MODELS/<model-name>/`，供所有 Agent 复用。
6. **维护与重装后自检**
   - 升级或重装公共工具后，用 `command -v <tool>`（或 `where.exe <tool>`）和 `<tool> --version` 确认生效路径指向 `$FOX_SHARED_BIN`（或系统 CUDA），避免被旧副本遮蔽。
