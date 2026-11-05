# Windows 桌面版构建

项目的 Windows 桌面版构建目标是 x64 NSIS 安装包。使用原生 Windows Node.js 和 electron-builder 打包；构建脚本会调用 WSL 生成 `.desktop/backend` 中的 Linux Node 运行时并转换 Windows 图标，最后检查安装包资源。输出文件名为 `release/windows/Fox CLI Setup <版本>.exe`。

## 环境要求

- Windows x64、WSL2（可运行 Linux 发行版）
- Windows 版 Node.js、npm，以及项目依赖（`npm ci`）
- WSL 发行版中的 Linux Node.js、`strip` 和 `ffmpeg`
- Windows `curl.exe`

从 Windows 终端进入项目目录，确认 `node`、`npm` 来自 Windows 环境，再运行 `npm run build:win`。项目需要放在 WSL 可访问的 Windows 盘符目录中，例如 `E:\wsl\fox-cli`；脚本通过 WSL 在同一目录准备 Linux 后端文件。

构建成功以脚本退出码 `0` 及资源校验通过为准。Windows 安装包位于 `release/windows/`；项目忽略此目录中的构建产物。若需分发，按 README 的发布流程上传对应版本的 Setup 安装包。
