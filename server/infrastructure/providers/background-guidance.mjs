import { backgroundDefaults } from '../../../shared/contracts/background-task.js';

export const backgroundGuidance = [
  backgroundDefaults,
  'For background jobs use the current Fox task entry. Keep the launcher attached.',
  'Report tracking only on registration, otherwise report the limitation.',
  'For background services use a bounded readiness check. Resume dependent work on completion.',
].join(' ');
