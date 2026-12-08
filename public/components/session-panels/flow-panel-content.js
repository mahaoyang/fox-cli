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

export const flowOfflineProtocol = `Fox 非实时框图协议 fox-flow/v1。无需读取或写入实时信箱，不提交实时请求，不创建监控，不在执行中更新图。仅在本轮回答结束时输出一个完整的 fox-flow JSON 围栏，界面用该完整图替换当前图，不输出增量补丁。图包含 title、nodes、edges；edges 使用 {from,to,label?}，from 和 to 引用节点 id；节点包含 id、title、status、plan:{goal,acceptance}、checks:[{id,title,status,evidence}]、artifacts:[{label,path,kind}]，kind 为 file 或 directory，path 为核实存在的绝对路径。节点状态为 pending/running/done/error/waiting/skipped/cancelled；检查状态为 pending/passed/failed/unverified；依赖不得循环，不为排版编造依赖。`;

const lifecycle = `生命周期：默认每次手动注入都开启一个独立范围，新规划只包含接下来要做的任务，新分析只覆盖最近一次已完成的工作，不汇总整场会话；新范围替换旧图，不能因为旧图存在就追加。只有用户明确要求继续同一任务、修正当前图或 cite 当前节点时才续接，保留相关证据并移除已不相关的节点，不拼接两张图。规划输出后进入等待确认，只有用户明确要求实施才继续；完成交付、取消或切换任务即结束本范围，结束后不再持续更新，失败或待验证如实保留。下一条普通消息不自动延续框图要求；结束后的修正必须由用户明确指定原任务。旧图留在历史中供查看，替换当前图不删除真实交付物。`;
const flowFormat = `节点填写 plan.goal、plan.acceptance 和 checks，图包含 title、nodes、edges，节点包含 id、title、status、plan、checks、artifacts。真实产物填写清晰 label、准确的绝对 path 和 kind（file 或 directory）；没有可核实产物时 artifacts 为空，不编造。${lifecycle}`;

export const flowInstructions = {
  plan: {
    label: '注入规划',
    text: `请采用“新任务规划模式”：针对接下来要做的新任务，在执行前明确目标、范围、依赖、验收标准和验证方法。尚未执行的节点与检查标记 pending 或 unverified，不把预期产物当成已有交付物。范围不明确时先澄清。此轮只规划，不实施，等待用户确认。${flowFormat}`
  },
  analysis: {
    label: '注入分析',
    text: `请采用“后追加分析模式”：只依据最近一次已完成工作的代码、验证记录和产物再现真实流程，方便 cite 交付物。先核实证据，区分完成、进行中和待验证；在说明与检查 evidence 中记录文件、行号或验证记录。此轮仅整理分析，不重新执行历史任务，不修改代码。输出后结束分析。${flowFormat}`
  }
};

export function flowInstructionRequest(mode, realtime = false) {
  const instruction = flowInstructions[mode];
  if (!instruction) throw new Error('未知框图模式');
  const live = mode === 'plan' && realtime;
  return {
    live,
    label: instruction.label,
    text: `${live ? '本次使用实时规划；新范围用 flow.replace，明确续接同一任务才用 flow.patch / node.update。任务结束时停止本任务所有 watch，保留最终图与产物；不要继续轮询或处理后续无关任务。' : flowOfflineProtocol}\n${instruction.text}`
  };
}
