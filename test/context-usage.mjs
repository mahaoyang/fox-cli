import assert from 'node:assert/strict';
import { claudeContext } from '../shared/policies/context-usage/adapters/claude.js';
import { codexContext } from '../shared/policies/context-usage/adapters/codex.js';
import { readContextUpdate, contextTooltip, latestContext } from '../shared/policies/context-usage/index.js';
import { normalizeKiroPacket } from '../shared/policies/context-usage/adapters/kiro.js';
import { modelWindow } from '../shared/policies/context-usage/adapters/model-windows.js';
const native = readContextUpdate({sessionUpdate:'usage_update',used:53000,size:200000},{provider:'kiro',model:'claude-opus-5'});
assert.deepEqual([native.used,native.remaining,native.size,native.percentage],[53000,147000,200000,26.5]);
assert.equal(native.sizeSource,'native');assert.equal(native.countsEstimated,false);
const kiro = meta => readContextUpdate({sessionUpdate:'session_info_update',_meta:{kiro:meta}},{provider:'kiro',model:'gpt-5.6-luna'});
const breakdown=kiro({kind:'context_usage',contextUsage:{usagePercentage:42.75},breakdown:{window:{sizeTokens:1000000,usagePercentage:42.75},totalChars:9000000}});
assert.deepEqual([breakdown.used,breakdown.remaining,breakdown.size,breakdown.percentage],[427500,572500,1000000,42.75]);
assert.equal(breakdown.countsEstimated,true);assert.equal(breakdown.percentageEstimated,false);
assert.equal(kiro({kind:'context_usage',usagePercentage:0}).used,0,'zero is a real measurement');
assert.equal(kiro({kind:'context_usage',usagePercentage:null}),null,'invalidation clears stale usage');
assert.equal(kiro({contextUsageInvalidated:true}),null);
assert.equal(readContextUpdate({sessionUpdate:'agent_message_chunk'}),undefined);
const usage={total:{totalTokens:99999999},last:{totalTokens:22560,inputTokens:20000,cachedInputTokens:19000,outputTokens:2560,reasoningOutputTokens:2000},modelContextWindow:100000};
const codex=codexContext(usage,'gpt-6-luna');
assert.deepEqual([codex.used,codex.remaining,codex.size,codex.percentage,codex.rawPercentage],[22560,77440,100000,12,22.56]);
assert.equal(codexContext({...usage,last:{totalTokens:12000}},'gpt-6-luna').percentage,0);
assert.equal(codexContext({...usage,last:{totalTokens:200000}},'gpt-6-luna').percentage,100);
assert.equal(codexContext({...usage,modelContextWindow:10000},'gpt-6-luna').percentage,100);
assert.equal(codexContext({...usage,last:undefined},'gpt-6-luna').used,null,'never substitutes cumulative total');
const fallback=codexContext({last:{totalTokens:22560}},'gpt-6-luna');
assert.equal(fallback.size,258400);assert.equal(fallback.sizeSource,'model-table');assert.equal(fallback.percentageEstimated,true);
assert.equal(codexContext({last:{totalTokens:20000}},'unknown-model').percentage,null);
assert.equal(modelWindow('kiro','auto'),null);assert.equal(modelWindow('codex','gpt-6.1-sol'),475000);
assert.equal(readContextUpdate({sessionUpdate:'usage_update',used:null,size:200000}).percentage,null,'null never becomes zero');
assert.equal(readContextUpdate({sessionUpdate:'usage_update',used:-1,size:0}),undefined);
assert.equal(contextTooltip(codex),'上下文已用 12.0%\n22.6K / 100K tokens\n最近请求：输入 20K（缓存 95%），输出 2.6K\n百分比同 Codex 终端，不计固定占用的 12K');
assert.match(contextTooltip(fallback),/约 22\.6K \/ 258\.4K tokens/);assert.match(contextTooltip(breakdown),/约 427\.5K \/ 1M tokens/);
const claude = claudeContext({ model: 'claude-test', usage: { input_tokens: 50, cache_read_input_tokens: 900, cache_creation_input_tokens: 150, output_tokens: 50 } },
  { size: 10000, selected: 'default', turnUsage: { requests: 2, cacheRead: 1200, output: 120 } });
assert.equal(claude.used, 1150);
assert.match(contextTooltip(claude), /最近请求：输入 1\.1K（缓存 82%），输出 50/);
assert.match(contextTooltip(claude, { brief: true }), /^上下文已用 .*%\n最近请求.*\n本轮：2 次请求，输入 1\.2K（缓存 100%），输出 120$/);
console.log('Context: native ACP/Kiro/Codex counts, baseline, zero/invalidation, model fallback and unknowns PASS');

{
  const usage = percentage => ({ update: { sessionUpdate: 'session_info_update', _meta: { fox: { kind: 'context_usage', context: { percentage } } } } });
  const invalid = { update: { sessionUpdate: 'session_info_update', _meta: { fox: { contextUsageInvalidated: true } } } };
  const text = { update: { sessionUpdate: 'agent_message_chunk' } };
  assert.equal(latestContext([usage(10), usage(20), text]).percentage, 20);
  assert.equal(latestContext([usage(10), invalid, text]), null);
  assert.equal(latestContext([{ ...usage(10), historyOnly: true }, text]), undefined);
  const partial = { update: { sessionUpdate: 'session_info_update', _meta: { kiro: { kind: 'context_usage' } } } };
  const model = { provider: 'kiro', model: 'gpt-5.6-luna' };
  assert.equal(latestContext([usage(10), partial], model).percentage, 10);
  const live = usage(95);
  live.update._meta.fox.live = true;
  assert.equal(latestContext([usage(10), live], model).percentage, 10);
  const replay = { sessionId: 's', historyOnly: true, update: {
    sessionUpdate: 'session_info_update', title: 'session title',
    _meta: { kiro: { kind: 'context_usage', usagePercentage: 12, replay: true } },
  } };
  const normalized = normalizeKiroPacket(replay, model.model);
  assert.equal(normalized.historyOnly, true);
  assert.equal(normalized.update.title, 'session title');
  assert.equal(normalized.update._meta.fox.replay, true);
  assert.equal(readContextUpdate(normalized.update).percentage, 12);
  assert.equal(latestContext([usage(10), normalized]).percentage, 10);
  console.log('PASS: latest stored context figure, invalidation, partial reports, live progress and replay');
}

{
  const { createContextState } = await import('../public/features/conversation/model-usage.js');
  const state = { configOptions: [{ id: 'model', currentValue: 'gpt-5.6-luna' }] };
  const item = { id: 'p', sessionId: 's' };
  const context = createContextState({ state, selected: () => item });
  context.setContextUsage({ percentage: 27 });
  context.setContextUsage(null);
  assert.equal(context.restoreContextUsage(), true, 'a temporary view reset preserves cached usage');
  context.setContextUsage(null, { invalidate: true });
  assert.equal(context.restoreContextUsage(), false, 'an authoritative invalidation evicts cached usage');
  assert.equal(state.contextUsage, null);
}
