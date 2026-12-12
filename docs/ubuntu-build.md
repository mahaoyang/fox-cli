# Ubuntu 26.04 桌面包

> Linux 版暂时停止维护，不再提供后续构建、验证和发布支持。本文仅保留历史构建记录。

历史版本曾通过 `npm run build:linux` 构建 x86-64 包，该入口已退役。

推荐在 Ubuntu 26.04 上安装 `dist/fox-cli-manager_1.0.0_amd64.deb`：

```sh
sudo apt install './dist/fox-cli-manager_1.0.0_amd64.deb'
```

安装包声明 GTK、AT-SPI、ALSA 的 t64 依赖，并保留旧包名作为备选。electron-builder 的安装脚本负责安装应用专属 AppArmor userns 策略。应用保留 Chromium 沙箱，不需要关闭系统 AppArmor。

Linux 构建只生成 DEB。升级或同版本覆盖安装均使用上面的 `apt install` 命令；同版本需要强制重装时使用：

```sh
sudo apt install --reinstall './dist/fox-cli-manager_1.0.0_amd64.deb'
```

安装前退出应用，安装后重新启动。保持包名 `fox-cli-manager` 和安装目录 `/opt/Fox CLI` 固定，由 dpkg 管理程序文件：同路径文件覆盖，新版不再包含的旧包文件自动删除，不按版本累加安装目录。不要先卸载，也不要手工清空配置目录。正式发布新版应递增 `package.json` 的版本号。

升级和卸载脚本不清理用户配置、凭据或会话数据，包括 `~/.fox-cli-manager`、`~/.config/fox-cli-manager`、`~/.codex`、`~/.claude` 和自定义 `FOX_DATA_DIR`。程序目录中不属于包管理的手工文件也不会被强删。CLI 下载运行时的旧版本由应用现有维护逻辑处理，与 DEB 覆盖安装分开。

自定义 `postrm` 仅在 `remove` / `purge` 时清理系统入口和应用专属 AppArmor 策略，升级、回滚和失败升级时直接返回。隔离升级检查：`fakeroot node scripts/check-deb-upgrade.mjs dist/fox-cli-manager_1.0.0_amd64.deb`，验证旧文件删除、程序覆盖、同版本重装、配置保留和升级钩子。此检查不运行修改宿主系统的 `postinst`。

Linux 后端复用 Electron 自带的 Node，不要求系统安装 Node，也不携带 Windows WSL 专用 Node。原生后端监听随机本地端口，避免与其他开发进程冲突。

旧运行时目录清理推迟到启动 30 秒后的维护任务，避免同步删除文件阻塞首屏。窗口在标题栏挂载后显示，CLI 预热不阻塞窗口显示。`~/.config/fox-cli-manager/startup.log` 记录后端就绪、窗口显示和页面加载耗时；该耗时从 Electron 主入口开始，不包含系统装载可执行文件的时间。

本次检查环境为 Ubuntu 24.04 / WSL2，使用默认沙箱完成桌面启动检查；另已核对 Ubuntu 26.04 官方 main 软件源的所有声明依赖，以及 deb 内的 AppArmor 策略和安装脚本。尚未在 Ubuntu 26.04 原生 GNOME / Wayland 上实机验证。

最终打包目录的单次空数据启动测量：主入口到后端就绪 221 ms、窗口显示 402 ms、页面加载完成 421 ms；从创建进程到检测到页面完成约 588 ms。该结果使用已有文件缓存，不代表目标机器的冷启动或大量历史数据启动耗时。延迟维护检查确认 HTTP 就绪时旧目录仍存在，约 30 秒后删除旧目录并保留当前运行时。

`desktop-runtime`、`runtime-resources`、`runtimes` 检查通过。额外运行的 `test/integration.mjs:78` 压缩失败状态断言未通过；在临时目录恢复本次修改前的同步清理逻辑后，也在相同断言处失败，该问题尚未修复。

参考：[Ubuntu 26.04 官方发行说明](https://documentation.ubuntu.com/release-notes/26.04/)、[electron-builder Linux / AppArmor 配置](https://www.electron.build/v26/docs/linux/)。

Linux 图标使用 `build/icons/` 中的 16–1024 像素 PNG，安装到 hicolor 图标主题的对应尺寸目录。DEB 安装及覆盖升级后刷新系统图标缓存；窗口使用 256 像素图标，`WM_CLASS` 与 `fox-cli-manager.desktop` 对齐。以上操作不修改用户配置。
