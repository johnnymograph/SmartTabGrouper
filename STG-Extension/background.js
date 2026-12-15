import {
  groupTabsSemantically,
  sortGroupsAlphabetically,
  collapseAllGroups,
  ungroupAllTabs,
  findDuplicateTabs,
  closeDuplicateTabs,
  canUndo,
  undoLastChange
} from './tab-grouper.js';
import { downloadModel, deleteModel, getModelState, setModelState } from './semantic.js';
import { DEFAULT_THRESHOLD, DEFAULT_MIN_TABS } from './settings.js';

const actions = {
  organizeTabs: request => groupTabsSemantically(request),
  sortAlphabetically: ({ windowId }) => sortGroupsAlphabetically(windowId),
  collapseGroups: ({ windowId }) => collapseAllGroups(windowId),
  ungroupAll: ({ windowId }) => ungroupAllTabs(windowId),
  findDuplicates: ({ windowId }) => findDuplicateTabs(windowId),
  closeDuplicates: ({ windowId, tabIds }) => closeDuplicateTabs(windowId, tabIds),
  canUndo: ({ windowId }) => canUndo(windowId),
  undo: ({ windowId }) => undoLastChange(windowId),
  getModelState: () => getModelState(),
  downloadModel: () => downloadModel(),
  deleteModel: () => deleteModel(),
  modelState: request => setModelState(request)
};

// Las acciones van de una en una para que no se pisen entre sí
let queue = Promise.resolve();
function enqueue(task) {
  const result = queue.then(task);
  queue = result.catch(() => {});
  return result;
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.target === 'offscreen') return false;
  const action = actions[request.action];
  if (!action) return false;
  enqueue(() => action(request)).then(
    result => sendResponse({ ok: true, result }),
    error => {
      console.error(`Error en "${request.action}":`, error);
      sendResponse({ ok: false, error: error.message });
    }
  );
  return true; // La respuesta es asíncrona
});

// Listener del atajo de teclado
chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== 'organize-tabs-shortcut') return;
  try {
    const windowId = tab?.windowId ?? (await chrome.windows.getLastFocused()).id;
    const saved = await chrome.storage.sync.get([
      'savedThreshold', 'savedMinTabs', 'savedCustomGroups', 'savedIgnoredWords'
    ]);
    const { useModel = false } = await chrome.storage.local.get('useModel');
    await enqueue(() => groupTabsSemantically({
      windowId,
      includeGrouped: false,
      threshold: saved.savedThreshold ?? DEFAULT_THRESHOLD,
      minTabs: saved.savedMinTabs ?? DEFAULT_MIN_TABS,
      customGroups: saved.savedCustomGroups ?? '',
      ignoredWords: saved.savedIgnoredWords ?? '',
      useModel
    }));
  } catch (e) {
    console.error('Error al organizar con el atajo:', e);
  }
});
