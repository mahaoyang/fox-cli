import { api } from '../../core/api.js';
import { esc } from '../../ui/dom.js';

function modelsFor(provider) {
  return provider === 'elevenlabs'
    ? ['eleven_multilingual_v2', 'eleven_flash_v2_5', 'eleven_turbo_v2_5']
    : ['s1', 'speech-1.6'];
}

export function voiceForm(id, voice, { fishAudio, elevenLabs }) {
  const voiceProvider = (voice?.provider === 'elevenlabs' && elevenLabs) || (!fishAudio && elevenLabs) ? 'elevenlabs' : 'fish-audio';
  const voiceRef = voice?.voiceId || voice?.referenceId || '';
  const voiceModels = modelsFor(voiceProvider);
  const currentModel = voiceModels.includes(voice?.model) ? voice.model : voiceModels[0];
  return `
    <div class="channel-proxy-box">
      <p class="settings-note">配置该频道的默认配音音色 ID，随频道备份迁移；API Key 在设置 → 第三方服务中统一管理。</p>
      <div class="channel-proxy-row" style="margin-top:6px">
        <select data-voice-provider="${esc(id)}" class="channel-inline-select" aria-label="配音引擎">
          ${fishAudio ? `<option value="fish-audio" ${voiceProvider === 'fish-audio' ? 'selected' : ''}>Fish Audio</option>` : ''}
          ${elevenLabs ? `<option value="elevenlabs" ${voiceProvider === 'elevenlabs' ? 'selected' : ''}>ElevenLabs</option>` : ''}
        </select>
        <input type="text" data-voice-ref="${esc(id)}" value="${esc(voiceRef)}" placeholder="${voiceProvider === 'elevenlabs' ? 'ElevenLabs 音色 ID（voice_id）' : 'Fish Audio 音色 ID（reference_id）'}" style="flex:1;min-width:180px" />
        <select data-voice-model="${esc(id)}" class="channel-inline-select" aria-label="配音模型">
          ${voiceModels.map(m => `<option value="${m}" ${currentModel === m ? 'selected' : ''}>${m}</option>`).join('')}
        </select>
        <button type="button" class="outline-button small" data-action="voice-preview" data-id="${esc(id)}">试听</button>
        <button type="button" class="primary-button small" data-action="voice-save" data-id="${esc(id)}">保存</button>
        ${voiceRef ? `<button type="button" class="outline-button small" data-action="voice-clear" data-id="${esc(id)}">清除</button>` : ''}
      </div>
    </div>
  `;
}

function readVoice(btn) {
  const card = btn.closest('.channel-card');
  const provider = card.querySelector('[data-voice-provider]').value;
  const referenceId = card.querySelector('[data-voice-ref]').value.trim();
  const model = card.querySelector('[data-voice-model]').value || modelsFor(provider)[0];
  return { provider, referenceId, voiceId: referenceId, model };
}

export function createChannelVoice({ listEl, render, refreshStatus, toast }) {
  const expandedVoices = new Set();   // channelId
  let previewRequest, activePreviewAudio, previewChannel;
  function stopPreview() {
    previewRequest?.abort();
    previewRequest = null;
    previewChannel = null;
    if (!activePreviewAudio) return;
    activePreviewAudio.pause();
    URL.revokeObjectURL(activePreviewAudio.src);
    activePreviewAudio = null;
  }

  listEl?.addEventListener('change', event => {
    const select = event.target.closest?.('select[data-voice-provider]');
    if (!select) return;
    const card = select.closest('.channel-card');
    card.querySelector('[data-voice-ref]').placeholder = select.value === 'elevenlabs'
      ? 'ElevenLabs 音色 ID（voice_id）' : 'Fish Audio 音色 ID（reference_id）';
    card.querySelector('[data-voice-model]').replaceChildren(...modelsFor(select.value).map(m => new Option(m, m)));
  });

  async function handle(btn, id, action) {
    if (action === 'voice-toggle') {
      if (expandedVoices.has(id)) close(id);
      else expandedVoices.add(id);
      render();
      return;
    }

    if (action === 'voice-save' || action === 'voice-clear') {
      const clear = action === 'voice-clear';
      const data = clear ? { clear: true } : readVoice(btn);
      if (!clear && !data.referenceId) {
        toast(data.provider === 'elevenlabs' ? '请填写 ElevenLabs 音色 ID' : '请填写 Fish Audio 音色 ID');
        return;
      }
      btn.disabled = true;
      try {
        await api(`/api/channels/${encodeURIComponent(id)}/voice`, 'PUT', data);
        toast(clear ? '频道音色已清除' : '频道音色已保存');
        await refreshStatus();
      } catch (error) {
        toast(error);
      } finally {
        btn.disabled = false;
      }
      return;
    }

    if (action === 'voice-preview') {
      const { provider, referenceId, model } = readVoice(btn);
      const prevText = btn.textContent;
      btn.disabled = true;
      btn.textContent = '生成中…';
      stopPreview();
      previewChannel = id;
      const request = previewRequest = new AbortController();
      try {
        const endpoint = provider === 'elevenlabs' ? '/api/elevenlabs/preview' : '/api/fish-audio/preview';
        const resp = await fetch(endpoint, {
          signal: request.signal,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ referenceId, voiceId: referenceId, model, modelId: model }),
        });
        if (!resp.ok) {
          let errMsg = `试听失败（HTTP ${resp.status}）`;
          try { const j = await resp.json(); if (j?.error) errMsg = j.error; } catch {}
          throw new Error(errMsg);
        }
        const blob = await resp.blob();
        if (request.signal.aborted) return;
        const url = URL.createObjectURL(blob);
        const audio = new Audio(url);
        activePreviewAudio = audio;
        audio.onended = audio.onerror = () => {
          if (activePreviewAudio === audio) stopPreview();
        };
        await audio.play();
      } catch (error) {
        if (request.signal.aborted) return;
        stopPreview();
        toast(error);
      } finally {
        btn.disabled = false;
        btn.textContent = prevText;
      }
    }
  }

  function close(id) {
    expandedVoices.delete(id);
    if (previewChannel === id) stopPreview();
  }
  return { handle, stopPreview, isOpen: id => expandedVoices.has(id), close };
}
