import { toolPaths } from '../../../shared/policies/tool-paths.js';
import { $ } from '../../modules/ui.js';
import { finishCompactionActivity } from '../../modules/session-activity.js';
import { compactionText } from '../../../shared/policies/compaction.js';
import { readContextUpdate } from '../../../shared/policies/context-usage/index.js';
import { updateMetadata, turnCredits, creditEstimate, applyCreditEstimate } from '../../../shared/policies/providers.js';
import { contentText } from '../../../shared/policies/content.js';

export function createTranscriptEventHandler({ state, selected, currentModel, setContextUsage, renderUsage, rebuildCommands, setConfigOptions, isReplayingHistory, openModels, activityFor, scheduleMessageRender }) {
  function estimateTokens(text = '') {
    if (!text) return 0;
    const cjk = (text.match(/[\u3000-\u9fff\uf900-\ufaff\uff00-\uffef]/g) || []).length;
    return Math.max(1, Math.round(cjk * 0.65 + (text.length - cjk) * 0.25));
  }
  function updateTokenRate(message, { outputTokens, final = false } = {}) {
    if (!message || message.role !== 'assistant' || !message.streamStartedAt) return;
    const elapsedMs = Math.max(final ? 100 : 0, Date.now() - message.streamStartedAt);
    message.streamElapsedMs = elapsedMs;
    if (Number.isFinite(outputTokens) && outputTokens > 0) {
      message.outputTokens = outputTokens;
      message.outputTokensEstimated = false;
    } else if (message.outputTokensEstimated !== false) {
      message.outputTokens = estimateTokens(message.text);
      message.outputTokensEstimated = true;
    }
    if ((final || elapsedMs >= 250) && elapsedMs > 0 && message.outputTokens > 0) {
      message.tokenRate = message.outputTokens / (elapsedMs / 1000);
    }
  }
  return function handleUpdate(packet) {
    if (packet.sessionId && packet.sessionId !== selected()?.sessionId) return;
    const u = packet.update || packet; const kind = u.sessionUpdate;
    const context = readContextUpdate(u, { provider: selected()?.provider, model: currentModel() });
    if (context !== undefined && !packet.historyOnly && !packet.earlierPage) {
      setContextUsage(context, { invalidate: true }); renderUsage();
    }
    if (kind === 'available_commands_update' && !packet.historyOnly && !packet.earlierPage) { state.advertisedCommands = u.availableCommands || []; rebuildCommands(); }
    if (kind === 'config_option_update' && !packet.historyOnly && !isReplayingHistory() && !packet.earlierPage) { setConfigOptions(u.configOptions || []); const entry = selected()?.conversations?.find(c => c.sessionId === selected()?.sessionId); if (entry) entry.session = { ...entry.session, configOptions: state.configOptions }; rebuildCommands(); if (document.querySelector('.model-surface:not(.hidden)') && !state.busy) openModels(); }
    if (kind === 'fox_compaction') {
      if (!packet.historyOnly && !isReplayingHistory()) finishCompactionActivity(activityFor());
      state.messages.push({ role: 'status', text: compactionText(u), compaction: true });
      scheduleMessageRender();
    }
    if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') {
      const role = kind === 'agent_thought_chunk' ? 'thought' : 'assistant', text = contentText(u.content);
      let last = u.messageId ? state.messages.find(m => m.role === role && m.messageId === u.messageId && m.historyOrigin === packet.historyOrigin) : state.messages.at(-1);
      if (!last || last.role !== role || last.historyOrigin !== packet.historyOrigin || (!u.messageId && last.final)) { last = { role, text: '', ...(packet.historyOrigin ? { historyOrigin: packet.historyOrigin, historyOnly: true } : {}), ...(u.messageId ? { messageId: u.messageId } : {}) }; state.messages.push(last); }
      last.text = u.replace ? text : last.text + text;
      if (u.replace) last.replacedText = true;
      if (role === 'assistant' && text && !packet.historyOnly && !isReplayingHistory()) {
        if (!last.streamStartedAt) last.streamStartedAt = Date.now();
        updateTokenRate(last);
      }
      scheduleMessageRender();
    }
    if (kind === 'session_info_update' && updateMetadata(u).kind === 'output_progress' && !packet.historyOnly && !isReplayingHistory()) {
      const turn = [...state.messages].reverse().find(m => m.role === 'user');
      if (turn) { turn.liveTokens = updateMetadata(u).tokens; scheduleMessageRender(); }
    }
    if (kind === 'session_info_update' && updateMetadata(u).kind === 'context_note') {
      // Reported once the exchange succeeds; it belongs above the message that started it.
      const at = state.messages.findLastIndex(m => m.role === 'user');
      state.messages.splice(at < 0 ? state.messages.length : at, 0, { role: 'status', text: updateMetadata(u).text });
      scheduleMessageRender();
    }
    if (kind === 'session_info_update' && updateMetadata(u).kind === 'message_completed') {
      const message = state.messages.find(m => m.messageId === updateMetadata(u).messageId && m.historyOrigin === packet.historyOrigin);
      if (message) { message.final = true; if (!packet.historyOnly && !isReplayingHistory()) updateTokenRate(message, { final: true }); }
    }
    if (kind === 'user_message_chunk' && u._meta?.foxContextNotes) state.messages.push({ role: 'status', text: u._meta.foxContextNotes.map(note => note.text).join('，'), ...(packet.historyOrigin ? { historyOrigin: packet.historyOrigin } : {}) });
    if (kind === 'user_message_chunk') { const text = contentText(packet.historyText ?? u.content); if (text && !(state.messages.at(-1)?.role === 'user' && state.messages.at(-1)?.text === text && state.messages.at(-1)?.historyOrigin === packet.historyOrigin)) { state.messages.push({ role: 'user', text, ...(packet.historyOrigin ? { historyOrigin: packet.historyOrigin } : {}) }); scheduleMessageRender(); } }
    if (u._meta?.fox?.backgroundLifecycle && !packet.historyOnly && !packet.earlierPage && !isReplayingHistory()) {
      state.backgroundLifecycleRevision = (state.backgroundLifecycleRevision || 0) + 1;
      if (kind === 'session_info_update') scheduleMessageRender();
    }
    if (kind === 'tool_call' || kind === 'tool_call_update') {
      let card = state.messages.find(m => m.role === 'tool' && m.toolCallId === u.toolCallId && m.historyOrigin === packet.historyOrigin);
      if (!card) { card = { role: 'tool', title: '工具调用', status: 'pending', toolCallId: u.toolCallId, ...(packet.historyOrigin ? { historyOrigin: packet.historyOrigin } : {}) }; state.messages.push(card); }
      if (u.cwd || u.locations || u.rawInput != null) Object.assign(card, toolPaths(u));
      if (u.title || u.kind) card.title = u.title || u.kind;
      if (u.status) card.status = u.status;
      if (u.outputDelta !== undefined) card.output = (card.output || '') + u.outputDelta;
      else if (u.content !== undefined) card.output = contentText(u.content);
      else if (u.rawOutput !== undefined) card.output = contentText(u.rawOutput);
      if (u.rawInput !== undefined) card.input = contentText(u.rawInput);
      scheduleMessageRender();
    }
    if (kind === 'session_info_update' && updateMetadata(u).kind === 'turn_completion') {
      const meta = updateMetadata(u);
      const last = state.messages.findLast(m => m.role === 'assistant' && m.historyOrigin === packet.historyOrigin);
      if (last) {
        last.final = true;
        if (!packet.historyOnly && !isReplayingHistory()) updateTokenRate(last, { outputTokens: meta.outputTokens, final: true });
        const credits = turnCredits(u);
        if (credits !== undefined) { last.credits = credits; delete last.creditsEstimated; }
      }
      scheduleMessageRender();
    }
    const estimate = kind === 'session_info_update' ? creditEstimate(u) : undefined;
    if (estimate && applyCreditEstimate(state.messages, estimate, { create: !packet.historyOnly })) scheduleMessageRender();
  };
}
