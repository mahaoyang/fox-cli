# 会话框图

聊天工具栏的“框图”打开左侧面板。“示例”展示分支与汇合；“导入 JSON”读取本地文件；“生成指令”把数据格式和当前任务的生成要求放入输入框，用户发送后由当前 Agent 生成。

只有 assistant 消息中完整有效的 `fox-flow` 围栏代码块会自动展示。普通文字、用户消息、思考和工具输出不会触发。更新必须提交完整图，流式输出不完整或校验失败时保留之前有效的图。当前采用文本协议，尚未注册独立 MCP 工具。

```fox-flow
{
  "title": "任务流程",
  "nodes": [
    { "id": "a", "title": "实现", "summary": "主要工作", "detail": "点击展开的补充说明", "status": "running" },
    { "id": "b", "title": "验证", "status": "pending" }
  ],
  "edges": [{ "from": "a", "to": "b", "label": "完成后" }]
}
```

节点状态为 pending、running、done、error。连线表达依赖，自动按层级排列，支持分支和汇合，暂不支持循环。最多 80 节点、160 连线，JSON 导入上限 256 KB；卡片不提供拖拽和手工坐标。长图在面板内滚动。

图与收起状态按配置和会话隔离，在当前窗口使用 sessionStorage 保存；AI 生成的图可从聊天历史恢复。手动导入的图未写入项目文件，关闭窗口后需要重新导入。收起后更新不自动展开。窄窗口采用覆盖面板；桌面宽窗口为面板预留左侧空间，任务队列在右侧显示。

实现位于 public/modules/flow-data.js、flow-panel.js 和 public/ui/flow.css，由 conversation-view 在会话消息更新时同步。面板展示不执行任务。
