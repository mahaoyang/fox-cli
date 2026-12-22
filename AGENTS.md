# AGENTS.md

## 打包规则（重要）

- **只打包 Windows 安装包**，不要打包 Linux（`.deb`）安装包。
- 在 WSL2 环境下，必须使用 **Windows x64 的 `node.exe`** 执行 `scripts/build-windows.mjs`（或 `npm run build:win`），不要使用 WSL Linux 的 `node`。
- 产物输出到 `release/windows/Fox CLI Setup <版本>.exe`。
- **WSL2 调用 `node.exe` 踩坑记录**：
  - 直接使用 fnm 真实安装路径，不要用 `AppData/Local/fnm_multishells` 下的临时目录。
  - 在 WSL2 非交互 shell 中调用 Windows `.exe` 时**必须加 `< /dev/null`**，否则会阻塞等待 stdin 导致静默卡死且无任何日志输出。
  - 标准打包命令：
    ```bash
    /mnt/c/Users/99263/AppData/Roaming/fnm/node-versions/v26.13.0/installation/node.exe scripts/build-windows.mjs < /dev/null
    ```
  - **正式发布 SOP**：递增版本号并提交到干净的 `main` 分支后，执行 `bash scripts/release-windows.sh`（可传 release notes 文件路径）。脚本会自动完成 Windows 打包、SHA256 校验、推送标签与创建 GitHub Release。发布成功后，本地 `release/windows/` 只保留本次发布的安装包。

## 历史 Bug 复盘

- **首页卡在 0 会话状态（`fd07521` 修复）**：
  - **现象**：打开首页一直停在 0 会话，无法加载实例与会话列表。
  - **根因**：`public/components/channels/channels.js`（当时在 `public/modules/`）中为代理配置绑定 `dragover`/`dragleave`/`drop`/`paste`/`change` 事件时误写了未声明变量 `channelsListEl`（实际变量名为 `listEl`）。`public/app.js` 在拉取 `/api/state` 之前同步调用 `setupChannels()`，抛出 `ReferenceError` 直接中断了后续初始化流程。
  - **修复与预防**：将 5 处 `channelsListEl` 改为 `listEl`；修改 `public/` 下在启动阶段同步执行的模块时，务必核对变量声明并检查控制台报错，避免单个模块异常拖垮首页初始化。
