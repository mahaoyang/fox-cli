# 模块边界

主入口保留应用组装、共享状态和操作编排。拆分按职责进行，避免为每个小函数增加一层转发。

## 前端

- `public/app.js`：当前配置与会话的操作编排、事件订阅。
- `modules/config-options.js`：ACP 分组选项解析、模型选项标准化。真实模型目录统一排除模拟模型；模拟会话本身仍可显示模拟模型。
- `modules/template-models.js`：从真实配置、缓存和在线目录汇总创建模板的模型，不为查询启动 CLI。
- `modules/reasoning.js`：思维深度名称与 CLI 实际支持选项。
- `modules/session-transfer.js`：迁移目标选择弹窗；释放连接、迁移与切换会话由主入口编排。
- `modules/transcript.js`、`history-preview.js`：共用消息显示与历史预览转换。
- `modules/resource-state.js`、`chat-storage.js`：会话草稿与队列状态，避免视图自行创建另一份持久化来源。

## 后端

- `server.mjs`：服务组装、路由与跨模块操作编排。
- `server/proxy-manager.mjs`：代理配置校验、sing-box 进程启动及环境注入。
- `server/proxy.mjs`：代理 URI 解析与端口探测，不管理应用状态。
- `server/providers/`、`server/acp.mjs`：CLI 协议适配与传输。
- `server/creation-settings.mjs`：创建时复制设置及旧数据迁移；读取局部设置不级联父级。
- `server/session-lifecycle.mjs`、`session-transfer.mjs`：会话归档、删除、垃圾回收与迁移。

旧数据迁移代码不等同于无效代码：保留仍被旧配置使用的读取兼容，清理重复实现。新增模块随目录一起进入桌面后端打包，不单独维护文件白名单。

## 检查

`npm test` 自动发现 `test/` 顶层测试。真实 CLI 升级协议检查使用 `npm run test:cli`，浏览器交互检查位于 `test/browser/`。
