import { agentFeatureMethod, currentAgentSession } from '../../../shared/policies/agent-features.js';
import { cliCommands } from '../../../shared/policies/commands.js';

// Apply the selected CLI's capabilities and session options together so that
// the slash menu and model controls use the same native session.
export function createSessionCapabilities({
  state, selected, setContextUsage, setConfigOptions, restoreContextUsage,
  refreshCommands, refreshCredits, renderUsage, hideModelSurfaces,
}) {
  function supports(feature) {
    const item = selected();
    return !!agentFeatureMethod(state.initialized, feature, item?.provider, currentAgentSession(item));
  }
  function availableCommands() {
    return cliCommands({
      provider: selected()?.provider, compact: supports('compact'),
      modes: state.modes, advertised: state.advertisedCommands,
    });
  }
  function rebuildCommands() {
    state.commands = availableCommands();
    refreshCommands();
    renderUsage();
  }
  function acceptInit(init) {
    state.initialized = init;
    refreshCredits();
    rebuildCommands();
  }
  function acceptSession(session) {
    setContextUsage(null);
    setConfigOptions(session?.configOptions || []);
    restoreContextUsage();
    const item = selected();
    const entry = item?.conversations?.find(c => c.sessionId === item.sessionId);
    if (entry && session) entry.session = session;
    state.advertisedCommands = session?.availableCommands || [];
    state.modes = session?.modes?.availableModes || [];
    rebuildCommands();
    hideModelSurfaces();
  }
  return { supports, availableCommands, rebuildCommands, acceptInit, acceptSession };
}
