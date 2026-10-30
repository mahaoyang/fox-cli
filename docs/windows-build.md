# Windows 桌面版构建

项目的 Windows 桌面版构建目标是 x64 NSIS 安装包。构建脚本会先生成 `.desktop/backend`，再调用 electron-builder，最后检查安装包资源；输出文件名为 `dist/Fox CLI Setup <版本>.exe`。

## 环境要求

- Linux x64 或 WSL x64
- Linux 版 Node.js、npm，以及项目依赖（`npm ci`）
- Wine，包含 NSIS 使用的 32 位组件
- `curl`、`strip` 和 `ffmpeg`

使用 `npm run build:win` 前，确认 `node`、`npm` 来自 Linux 环境（例如 `command -v node` 不应显示 `/mnt/c/...`）。脚本会检查 Wine 的 32 位支持；缺少时会在构建开始时报错。

构建成功以脚本退出码 `0` 及资源校验通过为准。安装包位于 `dist/`；项目忽略此目录中的构建产物。若需分发，按 README 的发布流程上传对应版本的 Setup 安装包。
