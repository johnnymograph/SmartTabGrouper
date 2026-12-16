import {
  groupTabsSemantically,
  sortGroupsAlphabetically,
  collapseAllGroups,
  ungroupAllTabs,
  findDuplicateTabs,
  closeDuplicateTabs
} from './tab-grouper.js';
import { forgetGroupIds, trackGroup } from './kept-groups.js';
import { closeTabs } from './tab-closer.js';
import { changeProtection, moveTabs, renameGroup, ungroupTabs } from './tab-mover.js';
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
  setGroupKept: request => changeProtection(request),
  canUndo: ({ windowId }) => canUndo(windowId),
  undo: ({ windowId }) => undoLastChange(windowId),
  moveTabs: request => moveTabs(request),
  ungroupTabs: request => ungroupTabs(request),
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

// Con el atajo no hay popup a la vista: el resultado se muestra un momento sobre el icono
const BADGE_MS = 4000;
let badgeTimer = null;
async function showBadge(text, { color = '#2563eb', keep = false } = {}) {
  clearTimeout(badgeTimer);
  await chrome.action.setBadgeBackgroundColor({ color });
  await chrome.action.setBadgeTextColor({ color: '#ffffff' });
  await chrome.action.setBadgeText({ text });
  if (!keep) badgeTimer = setTimeout(() => chrome.action.setBadgeText({ text: '' }), BADGE_MS);
}

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== 'organize-tabs-shortcut') return;
  try {
    await showBadge('…', { keep: true });
    const windowId = tab?.windowId ?? (await chrome.windows.getLastFocused()).id;
    const { grouped, ungrouped } = await enqueue(() => organizeTabs({ windowId }));
    await showBadge(String(grouped + ungrouped));
  } catch (e) {
    console.error('Error al organizar con el atajo:', e);
    await showBadge('!', { color: '#dc2626' }).catch(console.error);
  }
});
