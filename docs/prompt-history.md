# 历史命令

历史命令是独立于聊天记录的功能，不从 UI 消息数组临时提取。数据链路为：composer 提交入口 → history-controller → HTTP 路由 → application actions → persistence store。预览导航只依赖 entries / scope / confirm，不负责网络或存储。

- 按账号隔离，跨会话复用，后台保存在数据目录 prompt-history.json（原子替换，0600）。每账号保留最近 1000 条。
- 从本功能启用后记录提交的文本，包括发送、插话、排队和输入框本地命令。记录表示提交意图，不保证提供商执行成功。后台执行队列不会重复记录。旧聊天不自动导入。
- 保存失败提示用户，但不阻塞发送。浏览不保存草稿，不发送请求给提供商。
- 单行输入 ↑↓ 浏览，Enter / 点击展开；Esc / 向下越过最新记录取消。多行输入保留方向键编辑。
- 输入框“历史命令”入口按当前账号查看、搜索全文、展开、回填、删除或清空。历史清理不影响聊天记录。
- 附件仅保留文本引用，不复制或延长附件生命周期，原文件失效时仍沿用发送时的缺失处理。
- GET /api/prompt-history?profileId=… 查询；POST 保存 {profileId, sessionId, text}；DELETE {profileId, id} 删除单条，省略 id 清空账号。接口沿用本地服务访问控制，不对外部提供商发请求。
