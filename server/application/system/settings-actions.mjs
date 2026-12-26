import { sessionComponentPreferences } from '../../../shared/policies/session-components.js';
import { providers } from '../../../shared/policies/providers.js';
import { actionResult } from '../result.mjs';
import { refreshSessionDefaults } from '../../domain/session-defaults.mjs';
import { cliSettings } from '../../domain/creation-settings.mjs';
import { validateRetention } from '../../domain/retention.mjs';

export function createSettingsActions({ writeJson, instances, formDefaults, save, appSettings, SETTINGS_STORE, publish }) {
  return async ({ operation: command, input = {} }) => {
    if (['get-settings', 'update-settings'].includes(command)) {
      if (command === 'get-settings') return actionResult(200, { settings: appSettings });
      if (command === 'update-settings') {
        const data = input;
        const cleanup = { ...appSettings.cleanup };
        for (const key of ['packages', 'orphans', 'versions', 'attachments']) {
          if (typeof data.cleanup?.[key] === 'boolean') cleanup[key] = data.cleanup[key];
        }
        if (data.cleanup?.attachmentHours !== undefined) {
          const hours = data.cleanup.attachmentHours;
          if (!Number.isInteger(hours) || hours < 1 || hours > 876000) throw new Error('附件清理时间须为 1 至 876000 小时的整数');
          cleanup.attachmentHours = hours;
        }
        const historyRetention = data.historyRetention ? validateRetention({ ...appSettings.historyRetention, ...data.historyRetention }) : appSettings.historyRetention;
        const tools = { ...appSettings.tools };
        if (data.tools) for (const [provider, patch] of Object.entries(data.tools)) {
          if (!providers[provider]) throw new Error('不支持的 CLI 类型');
          tools[provider] = cliSettings(tools[provider], patch);
        }
        const sessionComponents = sessionComponentPreferences(appSettings.sessionComponents, data.sessionComponents);
        const videoTools = typeof data.videoTools === 'boolean' ? data.videoTools : appSettings.videoTools;
        const next = { ...appSettings, videoTools, tools, cleanup, sessionComponents, ...(historyRetention ? { historyRetention } : {}) };
        writeJson(SETTINGS_STORE, next);
        Object.assign(appSettings, next);
        if (data.tools) {
          let profilesChanged = false;
          for (const item of instances.values()) {
            const provider = item.provider || 'kiro';
            if (!data.tools[provider]) continue;
            if ('threshold' in data.tools[provider]) publish(item.id, 'cli-threshold', { cliThreshold: tools[provider].threshold, thresholdRevision: tools[provider].thresholdRevision });
            if (item.settingsSource !== 'global' || !Object.keys(data.tools[provider]).some(key => key !== 'threshold')) continue;
            profilesChanged = true;
            refreshSessionDefaults(item, tools);
            publish(item.id, 'session-defaults', { settings: item.settings, settingsSource: item.settingsSource });
          }
          if (profilesChanged) save();
        }
        return actionResult(200, { settings: appSettings });
      }
    }
    if (command === 'update-defaults') {
      const data = input;
      for (const key of ['simulation', 'trust-tools', 'cleanup-workspace']) if (typeof data[key] === 'boolean') formDefaults[key] = data[key];
      writeJson(SETTINGS_STORE, appSettings);
      return actionResult(200, { formDefaults });
    }
  };
}
