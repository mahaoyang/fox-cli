import { normalizeStorybook } from '../../../shared/contracts/storybook.js';

export const storybookInstruction = `请以非实时分析方式，将当前会话的故事、脚本、分镜和可用视觉素材整理为可预览的故事板，为各分镜及镜头内关键帧配上文本解释。先理解用户本轮目标，并核对相关工作的完成情况：已完成时直接盘点实际成果；尚未开始或只完成一部分时，先按当前任务要求完成剩余工作，再盘点并写入故事书，不要把分析注入理解成停止执行、只查找现有图片。复用已完成且有效的成果，避免重复制作。需要帧图预览时，使用项目已有的制作、渲染或提帧流程产出分镜代表帧及关键帧，无需为了预览先渲染完整视频；不要求调用 AI 图片生成能力。优先读取会话已引用的素材和明确的输出目录，不为找图反复扫描整个项目。图片必须实际产出并核实后才能引用，不把 prompt 或纯文本分镜当作帧图交付。若缺少必要素材、工具或执行失败导致无法完成，明确说明具体阻塞原因，保留已完成成果并如实标记未完成节点，不以空目录盘点代替执行，也不声称已完成。输出必须使用语言标签精确为 fox-storybook 的代码围栏，不得使用 json、无标签围栏或裸 JSON。完整格式如下：\n\`\`\`fox-storybook\n{"title":"故事标题","shots":[{"id":"shot-1","title":"分镜标题","description":"镜头内容、景别、动作和叙事解释","prompt":"出图提示词","image":"/已核实的本地图片绝对路径/shot.png","status":"done","frames":[{"id":"frame-1","title":"关键帧标题","description":"帧内动作解释","image":"/已核实的本地图片绝对路径/frame.png","status":"done"}]}]}\n\`\`\`\nshots 顺序就是主线顺序，frames 是该分镜内按时间排列的关键帧。所有 ID 唯一且修改时保留；最多 40 分镜，总节点最多 80，每分镜最多 20 关键帧。图片未生成时省略 image，status 使用 pending/running/error，如实描述，不能编造图片路径或声称已出图。分析完成后输出完整有效故事板，不输出补丁。修改批注时输出完整 fox-storybook，保留其他分镜。`;
export const storybookPlanInstruction = `请以非实时规划方式，根据当前会话的故事要求规划故事书。只生成文本，不调用图片生成能力，不查找或填写图片路径。输出必须使用语言标签精确为 fox-storybook 的代码围栏，不得使用 json、无标签围栏或裸 JSON。完整格式如下：\n\`\`\`fox-storybook\n{"title":"故事标题","shots":[{"id":"shot-1","title":"分镜标题","description":"镜头内容、景别、动作和叙事解释","status":"pending","frames":[{"id":"frame-1","title":"关键帧标题","description":"帧内动作解释","status":"pending"}]}]}\n\`\`\`\n省略所有 image 字段，文本直接用于故事书卡片预览。shots 顺序决定主线顺序，frames 按镜头内时间排列。所有 ID 唯一，修改时保留；最多 40 分镜，总节点最多 80，每分镜最多 20 关键帧。输出完整结果，不输出补丁。`;
export const storybookExample = normalizeStorybook({
  title: '雨夜归途 · 示例',
  shots: [
    {
      id: 's1',
      title: '01 · 站台',
      description: '远景：夜雨中的站台，主人公望向远处。',
      frames: []
    },
    {
      id: 's2',
      title: '02 · 相遇',
      description: '中景：两个人在路灯下相认。',
      frames: [
        { id: 'f1', title: '抬头', description: '主人公听见呼唤，抬起头。' },
        {
          id: 'f2',
          title: '微笑',
          description: '目光相遇，表情从惊讶变成微笑。'
        }
      ]
    },
    { id: 's3', title: '03 · 同行', description: '远景：两人撑伞走入雨幕。' }
  ]
});

// Both toolbar actions and shortcuts share the selected delivery mode.
export function storybookInstructionRequest(mode, realtime = false) {
  if (!['plan', 'analysis'].includes(mode)) throw new Error('未知故事书模式');
  const planning = mode === 'plan';
  return {
    live: realtime,
    label: planning ? '故事板规划' : '故事板分析',
    text: (planning ? storybookPlanInstruction : storybookInstruction).replace('非实时', realtime ? '实时' : '非实时') + (realtime ? '\n执行中按实时故事书协议分批提交完整故事书，最终保留完整围栏用于恢复。' : '')
  };
}
