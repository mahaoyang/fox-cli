# AGENTS.md

## 打包规则（重要）

- **只打包 Windows 安装包**，不要打包 Linux（`.deb`）安装包。
- 在 WSL2 环境下，必须使用 **Windows x64 的 `node.exe`** 执行 `scripts/build-windows.mjs`（或 `npm run build:win`），不要使用 WSL Linux 的 `node`。
- 产物输出到 `release/windows/Fox CLI Setup <版本>.exe`。
