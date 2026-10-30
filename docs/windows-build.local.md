# 本机 Windows 打包记录（仅本地）

此文件包含当前 WSL 主机的用户目录路径，不提交到仓库。

在 `/home/ha/workspace/fox-cli` 中已验证成功的命令：

```sh
cd /home/ha/workspace/fox-cli
WINEPREFIX=/home/ha/.cache/fox-cli-build/wine-prefix-fixed \
  /home/ha/.local/share/fnm/node-versions/v24.11.1/installation/bin/node \
  scripts/build-windows.mjs
```

这台机器的 Linux Node 未加入 `PATH`，`npm` 解析到 Windows 安装；该命令直接调用 Linux Node，并使用通过脚本预检的 Wine 前缀。仅适用于本机。成功标准是脚本以退出码 `0` 结束且资源校验通过。
