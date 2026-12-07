# Windows 桌面版构建

项目的 Windows 桌面版构建目标是 x64 NSIS 安装包。使用原生 Windows Node.js 和 electron-builder 打包；构建脚本会调用 WSL 生成 `.desktop/backend` 中的 Linux Node 运行时并转换 Windows 图标，最后检查安装包资源。输出文件名为 `release/windows/Fox CLI Setup <版本>.exe`。

## 环境要求

- Windows x64、WSL2（可运行 Linux 发行版）
- Windows 版 Node.js、npm，以及项目依赖（`npm ci`）
- WSL 发行版中的 Linux Node.js、`strip` 和 `ffmpeg`
- Windows `curl.exe`

Windows Node.js 由 **Windows 版 fnm** 管理。不要用 WSL/Linux 的 `node` 执行 electron-builder，也不要根据 WSL 的 `node -v` 判断 Windows Node 版本。查看 Windows fnm 当前默认版本：

```powershell
fnm exec --using=default node -p "process.execPath"
fnm exec --using=default node -p "process.version + ' ' + process.platform + '/' + process.arch"
```

路径应为 Windows 路径，平台为 `win32/x64`。在 Windows PowerShell 中进入仓库后，先加载 fnm 环境，再运行构建：

```powershell
fnm env --shell powershell | Out-String | Invoke-Expression
fnm use default
node -p "process.execPath + ' ' + process.version + ' ' + process.platform + '/' + process.arch"
npm run build:win
```

从 WSL 启动时，显式调用 Windows fnm 的 `node.exe`；不要用 WSL 默认 `node`：

```bash
/mnt/c/Users/<用户名>/AppData/Roaming/fnm/aliases/default/node.exe scripts/build-windows.mjs
```

若 fnm 安装位置不同，以 `fnm exec --using=default node -p "process.execPath"` 的输出为准，并用 `wslpath -u '<Windows 路径>'` 转成 WSL 可访问路径。

默认命令 `npm run build`（等同于 `npm run build:win`）生成 Windows x64 安装包。项目可放在本地盘符或 WSL 文件系统中；从 WSL 启动时脚本通过 `wslpath` 识别 UNC 路径，并在当前发行版准备 Linux 后端文件。两种方式都需要 WSL 中可用的 Linux Node.js、`strip` 和 `ffmpeg`。

Windows 安装包默认使用 7-Zip LZMA2 快速压缩（级别 1），压缩线程随可用逻辑核心数调整，最多 16 个。可通过 `ELECTRON_BUILDER_COMPRESSION_LEVEL` 临时调整级别（0 为仅存储，9 为最高压缩）。从 WSL 调用时，通过 `WSLENV` 的 `ELECTRON_BUILDER_COMPRESSION_LEVEL/w` 条目将变量传给 Windows Node.js。

构建成功以脚本退出码 `0` 及资源校验通过为准。Windows 安装包位于 `release/windows/`；项目忽略此目录中的构建产物。若需分发，按 README 的发布流程上传对应版本的 Setup 安装包。
