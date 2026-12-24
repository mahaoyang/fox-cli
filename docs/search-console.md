# Google Search Console

## 首次连接

1. 在 Google Cloud 中选择 OAuth 客户端所属项目，启用 [Google Search Console API](https://console.cloud.google.com/apis/library/searchconsole.googleapis.com)。在 Google Auth Platform 配置应用受众和只读权限 `https://www.googleapis.com/auth/webmasters.readonly`。处于外部测试阶段时将登录账号加入测试用户。
2. 先在 Fox 设置 → 工具与扩展中开启「视频工具」，再到设置 → 第三方服务 → Google Search Console 选择「用 YouTube 客户端」，或导入从 Google Cloud 下载的桌面应用 OAuth 客户端 JSON。复用时只读取当前客户端 ID 和密钥，单独申请授权。YouTube 的频道令牌、API Key 和代理设置不参与查询。
3. 点「打开授权页」，用有站点访问权限的账号同意授权。回调由本机 127.0.0.1 随机端口接收，等待上限五分钟。WSL 模式下 Windows 浏览器需要能访问 WSL 的本机回环端口。
4. 展开「可用站点」可查看授权时获取的资源列表，重新授权可刷新列表。各会话共享授权，Agent 根据任务独立选择站点。例如 Insights 地址的 resource_id 解码为 `https://www.ping100.cc/` 时，Agent 会查询该 URL 前缀。
5. 输入框下方「工具」勾选 Google Search Console。可提问「比较最近 28 个已结算日与前 28 天的点击、展示、CTR 和排名，分别列出增长和下降最多的页面与搜索词」。

## 模块边界

- `server/bootstrap/components.mjs` 注册可选组件和会话工具。将 `search-console` 加到 `FOX_DISABLED_COMPONENTS` 后重启可关闭入口。停用组件不会清理本地数据。
- `server/infrastructure/components/search-console/` 中的 index 注册本机路由并发布技能，oauth 管理 PKCE、state、回调和取消，store 保存本机配置。授权成功且读取站点列表后才替换旧配置。
- `public/components/cloud-tools/search-console.js` 按需加载。设置界面读取授权进度和站点列表，不回传令牌。清除本地授权只删除 Fox 的 Search Console 配置。若需撤销 Google 端访问，在 Google 账号管理第三方连接，留意同项目的其他授权。
- `vendor/search-console/` 中的 config 统一校验 Fox 与独立 CLI 读取的授权文件，google 封装固定 Google 接口，cli 提供 sites 和 query。SKILL.md 定义 Agent 的调用和分析方式。查询范围和 API 上限见 [Search Analytics](https://developers.google.com/webmaster-tools/v1/searchanalytics/query)。
- Fox 数据目录下的 `credentials/search-console.json` 含明文刷新令牌和客户端配置。使用系统用户权限保护，不随第三方服务配置包导出。内置 CLI 每次查询都校验站点是否在授权列表中，Google 只读授权可覆盖账号有权访问的其他资源。同一系统用户下有文件访问权的程序也可能读取凭据。仅在可信环境使用。

## 验证

运行 `node test/search-console.mjs` 验证本机回调和模拟 Google API。运行 `node test/browser/optional-components.mjs` 验证界面、会话挂载与组件停用。线上验收时在技能目录运行 `node cli.mjs sites`，再按 SKILL.md 查询一个已有数据的日期范围。
