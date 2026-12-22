import fs from 'node:fs/promises';
import path from 'node:path';
import { writeAtomic } from '../../persistence/atomic-file.mjs';

// Per-channel settings Fox owns: proxy and voice. Writes run one at a time.
export function createChannelMeta({ homeDir, ensureDirs }) {
  const channelMetaPath = path.join(homeDir, 'channel-meta.json');

  async function readChannelMeta() {
    try {
      const meta = JSON.parse(await fs.readFile(channelMetaPath, 'utf8'));
      if (!meta || typeof meta !== 'object' || Array.isArray(meta)) throw new Error('格式无效');
      return meta;
    } catch (error) {
      if (error.code === 'ENOENT') return {};
      throw new Error('无法读取频道配置，已停止操作，请检查频道配置文件', { cause: error });
    }
  }

  let pending = Promise.resolve();
  function updateChannelMeta(update) {
    const task = pending.then(async () => {
      const meta = await readChannelMeta();
      const result = update(meta);
      await ensureDirs();
      writeAtomic(channelMetaPath, JSON.stringify(meta, null, 2) + '\n');
      return result;
    });
    pending = task.catch(() => {});
    return task;
  }

  async function saveChannelVoice(channelId, { provider = 'fish-audio', referenceId, voiceId, model, clear = false } = {}) {
    const id = String(channelId || '').trim();
    if (!id) throw Object.assign(new Error('缺少频道标识'), { status: 400 });
    const cleanProvider = String(provider || 'fish-audio').trim().toLowerCase() === 'elevenlabs' ? 'elevenlabs' : 'fish-audio';
    const ref = String(voiceId || referenceId || '').trim();
    const defaultModel = cleanProvider === 'elevenlabs' ? 'eleven_multilingual_v2' : 's1';
    const cleanModel = String(model || defaultModel).trim() || defaultModel;
    if (!clear && !ref) {
      throw Object.assign(new Error(cleanProvider === 'elevenlabs' ? '请填写 ElevenLabs 音色 ID（voice_id）' : '请填写 Fish Audio 音色 ID（reference_id）'), { status: 400 });
    }
    const voice = await updateChannelMeta(meta => {
      if (clear) {
        if (meta[id]) delete meta[id].voice;
      } else {
        meta[id] = {
          ...meta[id],
          voice: cleanProvider === 'elevenlabs'
            ? { provider: 'elevenlabs', voiceId: ref, referenceId: ref, model: cleanModel }
            : { provider: 'fish-audio', referenceId: ref, model: cleanModel },
        };
      }
      return meta[id]?.voice || null;
    });
    return { channelId: id, voice };
  }

  return { readChannelMeta, updateChannelMeta, saveChannelVoice };
}
