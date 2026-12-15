import {
  groupTabsSemantically,
  sortGroupsAlphabetically,
  collapseAllGroups,
  ungroupAllTabs,
  findDuplicateTabs,
  closeDuplicateTabs
} from './tab-grouper.js';
import { forgetGroupIds, setGroupKept, trackGroup } from './kept-groups.js';
import { closeTabs } from './tab-closer.js';
import { moveTabs, renameGroup } from './tab-mover.js';
import { openTabs } from './tab-opener.js';
import { canUndo, undoLastChange } from './undo.js';
import { downloadModel, deleteModel, getModelState, setModelState } from './semantic.js';
import { loadSettings } from './settings.js';

async function organizeTabs({ windowId, includeGrouped = false }) {
  return groupTabsSemantically({ windowId, includeGrouped, ...await loadSettings() });
}

const actions = {
  organizeTabs,
  sortAlphabetically: ({ windowId }) => sortGroupsAlphabetically(windowId),
  collapseGroups: ({ windowId }) => collapseAllGroups(windowId),
  ungroupAll: ({ windowId }) => ungroupAllTabs(windowId),
  findDuplicates: ({ windowId }) => findDuplicateTabs(windowId),
  closeDuplicates: ({ windowId, tabIds }) => closeDuplicateTabs(windowId, tabIds),
  closeTabs: request => closeTabs(request),
  setGroupKept: request => setGroupKept(request),
  canUndo: ({ windowId }) => canUndo(windowId),
  undo: ({ windowId }) => undoLastChange(windowId),
  moveTabs: request => moveTabs(request),
  renameGroup: request => renameGroup(request),
  openTabs: request => openTabs(request),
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

for (const name of ['onCreated', 'onUpdated']) {
  chrome.tabGroups[name].addListener(group => trackGroup(group).catch(console.error));
}
chrome.runtime.onStartup.addListener(() => forgetGroupIds().catch(console.error));

// Listener del atajo de teclado
chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== 'organize-tabs-shortcut') return;
  try {
    const windowId = tab?.windowId ?? (await chrome.windows.getLastFocused()).id;
    await enqueue(() => organizeTabs({ windowId }));
  } catch (e) {
    console.error('Error al organizar con el atajo:', e);
  }
});
