import { actionResult } from '../result.mjs';
import { refreshSessionDefaults, rememberSessionDefaults } from '../../domain/session-defaults.mjs';

export function createAccountDefaultActions({ save, conversations, publish, appSettings }) {
  return async ({ operation: command, input = {}, query = new URLSearchParams(), id, variant, item }) => {
      if (command === 'get-defaults') return actionResult( 200, { settings: item.settings, settingsSource: item.settingsSource });
      if (command === 'update-defaults') {
        const data = input;
        if (data.reset === true) {
          item.settingsSource = 'global';
          refreshSessionDefaults(item, appSettings.tools);
        } else {
          const entry = data.sessionId ? conversations.get(id)?.get(data.sessionId) : null;
          if (data.sessionId && (!entry || entry.archivedAt)) return actionResult( 404, { error: '会话不存在' });
          if (!data.settings || typeof data.settings !== 'object' || Array.isArray(data.settings) || !Object.keys(data.settings).length) return actionResult( 400, { error: '参数不能为空' });
          rememberSessionDefaults(item, entry, data.settings);
        }
        save();
        const result = { settings: item.settings, settingsSource: item.settingsSource };
        publish(id, 'session-defaults', result);
        return actionResult( 200, result);
      }

  };
}
