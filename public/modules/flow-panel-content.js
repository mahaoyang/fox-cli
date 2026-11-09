import { normalizeFlow } from './flow-data.js';

export const flowExample = normalizeFlow({
  title: '任务流程 · 示例',
  nodes: [
    { id: 'a', title: '理解需求', summary: '明确范围和验收条件', status: 'done' },
    { id: 'b', title: '实现界面', summary: '卡片、布局和交互', status: 'running' },
    { id: 'c', title: '准备验证', summary: '检查关键路径', status: 'pending' },
    { id: 'd', title: '验证并交付', summary: '汇合结果，完成交付', status: 'pending' }
  ],
  edges: [{ from: 'a', to: 'b' }, { from: 'a', to: 'c' }, { from: 'b', to: 'd' }, { from: 'c', to: 'd' }]
});

export const flowInstruction = `请先规划当前实际任务并建立框图，再开始执行。优先使用任务上下文中的 fox-live/v1 文件信箱：读取 connection.json、snapshot.json，通过 flow.replace 建图，各节点填写 plan.goal、plan.acceptance 和 checks（id/title/status/evidence）。执行中更新节点，必要时 flow.patch 调整依赖并记录 reason，耗时任务注册 watch.create 持续监控。检查用户事件，实际应用调整后 events.ack。交付前检查产物，用 check.update 记录 QA 结果与证据，失败则局部返工。禁止将文件存在当作完成或 QA 通过。如果没有实时协议能力，使用完整 fox-flow JSON 围栏，格式 {"title":"实际任务","nodes":[{"id":"step","title":"步骤","status":"pending","plan":{"goal":"目标","acceptance":"完成标准"},"checks":[{"id":"check","title":"检查项","status":"pending","evidence":""}],"artifacts":[]}],"edges":[]}，后续持续输出完整图。只使用真实已知路径，不猜测路径，保留有效交付物；依赖不得循环。`;
