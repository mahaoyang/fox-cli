import { browserPreference, rememberBrowserPreference } from '../../modules/preferences.js';
import { createTabLayout } from './tab-layout.js';

// Browser-local navigation. Neither profile snapshots nor rendering read storage.
export function createTabPreferences(state, read = browserPreference, write = rememberBrowserPreference) {
  function load(name) {
    try { return JSON.parse(read(name)); } catch { return null; }
  }
  const tabLayout = createTabLayout(state, load('tab-order'), keys => write('tab-order', JSON.stringify(keys)));
  let active = load('active-tab');
  if (typeof active?.instanceId !== 'string') active = null;
  function saveActiveTab(instanceId, sessionId) {
    if (active?.instanceId === instanceId && active?.sessionId === sessionId) return;
    active = { instanceId, sessionId };
    write('active-tab', JSON.stringify(active));
  }
  return { tabLayout, restoreActiveTab: () => active, saveActiveTab };
}
