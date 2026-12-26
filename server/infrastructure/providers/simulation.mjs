import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { speedOptions } from '../../../shared/policies/speed.js';

export function createSimulation(emit, savedSessions = []) {
  const child = new EventEmitter();
  let stopped = false;
  const tasks = new Map();
  const history = new Map(savedSessions.map(session => [session.sessionId, session]));
  const configOptions = [{ id: 'model', name: '模型', type: 'select', currentValue: 'simulation', options: [{ value: 'simulation', name: '模拟测试', _meta: { kiro: { rateMultiplier: 0 } } }] }, { id: 'reasoning_effort', category: 'thought_level', name: '思维深度', type: 'select', currentValue: 'medium', options: ['low','medium','high'].map(value => ({value, name:value})) }];
  configOptions.push(...speedOptions([{ id: 'fast' }]));
  const init = { agentInfo: { name: '模拟测试' }, agentCapabilities: { promptCapabilities: { image: true, embeddedContext: true }, loadSession: true, sessionCapabilities: { list: {}, close: {}, delete: {} }, _meta: { fox: { expertSteer: true }, kiro: { extensionMethods: ['_kiro/account/getUsage', '_kiro/session/compact', '_kiro/session/context', '_session/steer'] } } } };
  child.kill = () => { stopped = true; for (const task of tasks.values()) task.cancel(); queueMicrotask(() => child.emit('exit', 0)); };
  child.call = async (method, params) => {
    if (stopped) throw new Error('模拟配置已断开');
    if (method === 'initialize') return init;
    if (method === 'session/new') {
      const session = { sessionId: randomUUID(), cwd: params.cwd, configOptions: structuredClone(configOptions) };
      history.set(session.sessionId, session); return session;
    }
    if (method === 'session/list') return { sessions: [...history.values()].map(s => ({ ...s, title: '模拟会话', updatedAt: new Date().toISOString() })) };
    if (method === 'session/delete') { history.delete(params.sessionId); return {}; }
    if (method === 'session/close') return {};
    const task = tasks.get(params?.sessionId);
    if (method === '_session/steer') {
      if (!task) return { queued: false, dropped: '任务已结束' };
      task.steering.push({ ...params });
      emit({ sessionId: params.sessionId, update: { sessionUpdate: 'session_info_update', _meta: { kiro: { kind: 'steering_queued', messageId: params.messageId } } } });
      return { queued: true, messageId: params.messageId };
    }
    if (method === 'session/cancel') { task?.cancel(); return {}; }
    if (method === 'session/load') { const session = history.get(params.sessionId); if (!session) throw new Error('模拟会话不存在'); return session; }
    if (method === '_kiro/account/getUsage') return { success: true, data: { planName: '模拟测试 · 不消耗积分', usageBreakdowns: [{ resourceType: 'CREDIT', hasLimit: false }] } };
    if (method === '_kiro/session/compact') { await new Promise(resolve => setTimeout(resolve, 3000 + Math.random() * 2000)); if (stopped) throw new Error('模拟配置已断开'); emit({ sessionId: params.sessionId, update: { sessionUpdate: 'session_info_update', _meta: { kiro: { kind: 'summarization_completed' } } } }); return { compacted: true }; }
    if (method === '_kiro/session/context') return {};
    if (method === 'session/set_config_option') {
      const session = history.get(params.sessionId); if (!session) throw new Error('模拟会话不存在');
      const option = session.configOptions.find(o => o.id === params.configId);
      if (!option?.options.some(o => o.value === params.value)) throw new Error('当前模型不支持此选项');
      option.currentValue = params.value;
      return { configOptions: structuredClone(session.configOptions) };
    }
    if (method !== 'session/prompt') throw new Error(`模拟配置不支持 ${method}`);
    if (task) throw new Error('模拟任务正在执行');
    const steering = [];
    const current = { steering };
    tasks.set(params.sessionId, current);
    let cancelled = false;
    const cancellation = new Promise(resolve => { current.cancel = () => { cancelled = true; resolve(); }; });
    try {
      const replies = [
        '这是模拟测试，消息已收到。',
        '模拟任务正在处理，稍后就好。',
        '这是一条随机模拟回复，用于测试对话和任务排队。',
        '模拟测试成功，可以继续发送下一条任务。'
      ];
      const seed = replies[Math.floor(Math.random() * replies.length)];
      // Mix compact replies with near-1k replies so both transcript cases are
      // easy to exercise during simulation.
      const isLong = Math.random() < 0.5;
      const targetLength = isLong
        ? 850 + Math.floor(Math.random() * 151)
        : 40 + Math.floor(Math.random() * 81);
      const longParts = [
        '模拟测试正在逐段生成内容，用来检查流式显示是否正常。',
        '这段回复包含不同的句子，页面应持续更新，并在完成后恢复输入。',
        '如果队列里还有任务，可以在当前回复结束后继续处理。',
        '也可以点击停止，再从队列标题栏的运行按钮重新开始。',
        '这只是本地模拟数据，不会调用 Kiro，也不会消耗积分。',
        '调整窗口大小后，消息仍应保持换行并可以正常滚动。'
      ];
      let reply = isLong ? `${seed}\n` : '';
      let partIndex = Math.floor(Math.random() * longParts.length);
      while (reply.length < targetLength) {
        reply += isLong ? `${longParts[partIndex++ % longParts.length]}\n` : seed;
      }
      reply = Array.from(reply).slice(0, targetLength).join('');
      if (isLong) {
        reply = `## 模拟执行结果

${reply}

## 格式检查

**粗体**、*斜体*、~~删除线~~ 和 \`行内代码\`。

- 流式输出
- 任务排队
- [Kiro 文档](https://kiro.dev/docs/cli/)

> 这是本地模拟的引用内容。

| 项目 | 状态 |
| --- | --- |
| 流式 | 正常 |
| 队列 | 待处理 |

## 示例代码

\`\`\`javascript
const tasks = ['对话', '排队', '压缩'];
for (const task of tasks) {
  console.log(task);
}
// 长代码用于检查折叠预览
console.log('模拟完成');
\`\`\`
`;
      } else {
        reply = `**模拟测试**：${reply}

- 状态：正常
- 忙时按 \`Enter\` 自动排队`;
      }
      const chunks = reply.match(/[\s\S]{1,16}/gu) || [reply];
      const duration = params.queued ? 5000 + Math.random() * 5000 : isLong ? 3000 + Math.random() * 3000 : 900 + Math.random() * 1700;
      const interval = duration / chunks.length;
      for (let index = 0; index < chunks.length; index++) {
        // Accept steering at a stream boundary, then stream its acknowledgement
        // as part of this same turn before resuming the existing response.
        const additions = [];
        for (const message of steering.splice(0)) {
          emit({ sessionId: params.sessionId, update: { sessionUpdate: 'user_message_chunk', ...(message.foxMainBot ? { _meta: { foxMainBot: true } } : {}), content: { type: 'text', text: message.message } } });
          emit({ sessionId: params.sessionId, update: { sessionUpdate: 'session_info_update', _meta: { kiro: { kind: 'steering_injected', messageId: message.messageId } } } });
          additions.push(...(`\n已收到中途插话「${message.message}」，这是模拟测试，将按补充要求继续。\n`.match(/[\s\S]{1,16}/gu) || []));
        }
        chunks.splice(index, 0, ...additions);
        const text = chunks[index];
        let timer;
        await Promise.race([new Promise(resolve => { timer = setTimeout(resolve, interval); }), cancellation]);
        clearTimeout(timer);
        if (cancelled) return { stopReason: 'cancelled' };
        if (stopped) throw new Error('模拟配置已断开');
        emit({ sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } });
      }
      if (stopped) throw new Error('模拟配置已断开');
      emit({ sessionId: params.sessionId, update: { sessionUpdate: 'session_info_update', _meta: { kiro: { kind: 'turn_completion' } } } });
      return { stopReason: 'end_turn' };
    } finally { tasks.delete(params.sessionId); }
  };
  return child;
}
