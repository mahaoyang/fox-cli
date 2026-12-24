import { createCompactionGauge } from '../composer/compaction-gauge.js';
import { $ } from '../../ui/dom.js';

export function createSessionView({
  selected, syncSelectedUsage, renderList, renderAccount, renderMessages, renderModelUsage, activityFor,
  renderCancelReply, renderSessionTabs, syncDraft, syncTools, syncCompressionSettings, renderAccountDirectory, updateConnectionGate,
}) {
  const compactionGauge = createCompactionGauge($('#context-usage'));
  function renderUsage() {
    renderModelUsage();
    const item = selected();
    // Wait for the authoritative task before displaying compaction.
    const compacting = Boolean(item?.sessionId && activityFor().serverTask?.kind === 'compact');
    compactionGauge.sync({ compacting, owner: `${item?.id}:${item?.sessionId}` });
  }
  function render() {
    syncSelectedUsage();
    renderList();
    renderAccount();
    const item = selected();
    if (!item) { $('#top-instance').textContent = '选择配置'; renderMessages(); return; }
    $('#top-instance').textContent = item.name;
    renderSessions();
    renderMessages();
  }
  function renderSessions() {
    syncDraft();
    syncTools();
    syncCompressionSettings();
    const item = selected();
    renderAccountDirectory();
    renderSessionTabs();
    $('#session-tab-new').disabled = !item;
    renderUsage();
    $('#delete-chat').disabled = !item;
    updateConnectionGate();
    $('#prompt-input').disabled = !item || item.status === 'error';
    $('#prompt-placeholder').textContent = item?.sessionId ? '输入消息，/ 查看命令' : '输入消息将自动连接并新建会话';
    renderCancelReply();
  }
  return { render, renderSessions, renderUsage };
}
