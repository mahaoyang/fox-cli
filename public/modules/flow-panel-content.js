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

export const flowInstruction = `请根据当前会话的实际任务、进度和交付结果生成框图，必须使用 fox-flow 围栏代码块输出完整 JSON，不要把示例步骤或状态当成当前任务。格式：{"title":"实际任务名称","nodes":[{"id":"唯一标识","title":"实际步骤","summary":"简短进度","detail":"展开说明，支持 Markdown","status":"done","artifacts":[{"label":"交付文件或目录名称","path":"会话中已确认的本地路径","kind":"file"}]}],"edges":[{"from":"前置节点 id","to":"后续节点 id"}]}。节点 status 只能为 pending/running/done/error，按真实进度填写；edges 表示真实依赖，不要循环，不要为凑顺序编造依赖。将交付物逐项放入对应节点的 artifacts，卡片展开后可打开位置和预览图片、文本、音视频；不能只在 summary 中写“已交付”。保留已知的文件名、完整路径、版本区别和核验信息；多个版本分别列出。多产出时额外保留交付目录作为兜底，目录放入 artifacts 并设置 kind 为 directory；普通文件 kind 为 file。已知目录但个别文件路径不全时，保留目录入口并在 detail 说明，禁止猜测文件名。只使用会话中明确给出的路径，不猜测、不捏造；路径未知时在 detail 说明缺少路径。detail 可用 Markdown 链接补充目录或参考资料。没有交付物时 artifacts 使用空数组。后续更新必须输出完整 fox-flow 图，并保留仍然有效的交付物。`;
