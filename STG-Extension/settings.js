import { loadRules, loadTopics } from './rules.js';

export const DEFAULT_THRESHOLD = 0.24;
export const DEFAULT_MIN_TABS = 2;

export const NO_GROUP = -1; // Valor de Chrome para las pestañas sin grupo
export const GROUP_COLORS = ['blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'];

// Ajustes compartidos por el popup, el tablero y el atajo de teclado
export async function loadSettings() {
  const [{ savedThreshold, savedMinTabs }, { useModel }, rules, topics] = await Promise.all([
    chrome.storage.sync.get(['savedThreshold', 'savedMinTabs']),
    chrome.storage.local.get('useModel'),
    loadRules(),
    loadTopics()
  ]);
  return {
    threshold: savedThreshold ?? DEFAULT_THRESHOLD,
    minTabs: savedMinTabs ?? DEFAULT_MIN_TABS,
    useModel: useModel ?? false,
    rules,
    topics
  };
}
