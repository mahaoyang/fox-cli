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

const flowFormat = `节点填写 plan.goal、plan.acceptance 和 checks，图包含 title、nodes、edges，节点包含 id、title、status、plan、checks、artifacts，依赖不得循环。优先使用上面的 fox-live/v1 信箱；没有实时能力时输出完整 fox-flow JSON 围栏。已有图优先更新，保留真实产物和修改原因。`;

export const flowInstructions = {
  plan: {
    label: '注入规划',
    text: `请采用“新任务规划模式”：针对用户接下来要做的新任务，在实际执行前建立规划框图，明确目标、范围、依赖、验收标准和验证方法。尚未执行的节点标记 pending，检查标记 pending 或 unverified，不把预期产物当成已有交付物。任务范围不明确时先澄清。此轮只做规划，不开始实施，待用户确认或进一步要求后再执行。${flowFormat}`
  },
  analysis: {
    label: '注入分析',
    text: `请采用“后追加分析模式”：依据本会话已经完成的回答、实际工作、现有代码、验证记录和产物，再现做完后的真实流程，方便用户 cite 交付物。先核实证据，再建立或更新图；区分已完成、进行中和待验证事项，不把推测标记为完成。将每项真实交付物挂到对应节点的 artifacts，填写清晰的 label、准确的绝对 path 和 kind（file 或 directory）；在节点说明与检查 evidence 中记录可定位的文件、行号或验证记录。没有交付物或无法核实路径时如实说明，不编造文件。此轮仅整理分析，不重新执行历史任务；需要实际修改时等待用户另行要求。${flowFormat}`
  }
};
