import { DEFAULT_THRESHOLD, DEFAULT_MIN_TABS } from './settings.js';

const $ = id => document.getElementById(id);
const thresholdRange = $('thresholdRange');
const minTabsRange = $('minTabsRange');
const customGroupsInput = $('customGroupsInput');
const actionButtons = [...document.querySelectorAll('[data-action]')];

const windowId = (await chrome.windows.getCurrent()).id;
let pendingDuplicates = [];

function showStatus(text, isError = false) {
  $('statusMessage').textContent = text;
  $('statusMessage').classList.toggle('error', isError);
}

async function send(action, data = {}) {
  const response = await chrome.runtime.sendMessage({ action, windowId, ...data });
  if (!response?.ok) throw new Error(response?.error || 'No response');
  return response.result;
}

async function refresh() {
  const tabs = await chrome.tabs.query({ windowId });
  $('totalTabsCount').textContent = tabs.length;
  $('ungroupedTabsCount').textContent = tabs.filter(tab => tab.groupId === -1).length;
  $('groupsCount').textContent = new Set(tabs.map(tab => tab.groupId).filter(id => id !== -1)).size;
  $('undoBtn').disabled = !(await send('canUndo'));
}

// Ejecuta una acción con los botones bloqueados y actualiza los contadores al terminar
async function run(task) {
  actionButtons.forEach(button => { button.disabled = true; });
  hideDuplicates();
  showStatus('');
  try {
    showStatus((await task()) || '');
  } catch (e) {
    console.error(e);
    showStatus('Something went wrong. Please try again.', true);
  }
  actionButtons.forEach(button => { button.disabled = false; });
  await refresh().catch(console.error);
}

// ---------- Ajustes ----------

function updateLabels() {
  const value = parseFloat(thresholdRange.value);
  $('thresholdLabel').textContent = value < 0.2 ? 'Flexible' : value <= 0.3 ? 'Balanced' : 'Strict';
  $('minTabsVal').textContent = minTabsRange.value;
}

const readSettings = () => ({
  savedThreshold: parseFloat(thresholdRange.value),
  savedMinTabs: parseInt(minTabsRange.value, 10),
  savedCustomGroups: customGroupsInput.value.trim()
});

// Agrupa los cambios seguidos: storage.sync limita las escrituras por minuto
let saveTimer = null;
function saveSettings() {
  clearTimeout(saveTimer);
  saveTimer = null;
  return chrome.storage.sync.set(readSettings()).catch(e => {
    console.error(e);
    showStatus('Settings could not be saved.', true);
  });
}
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveSettings, 400);
}
// Si el popup se cierra antes, guarda lo pendiente
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && saveTimer !== null) saveSettings();
});

const saved = await chrome.storage.sync.get(['savedThreshold', 'savedMinTabs', 'savedCustomGroups']);
thresholdRange.value = saved.savedThreshold ?? DEFAULT_THRESHOLD;
minTabsRange.value = saved.savedMinTabs ?? DEFAULT_MIN_TABS;
customGroupsInput.value = saved.savedCustomGroups ?? '';
updateLabels();

for (const input of [thresholdRange, minTabsRange, customGroupsInput]) {
  input.addEventListener('input', () => {
    updateLabels();
    scheduleSave();
  });
}

// ---------- Duplicados ----------

function hideDuplicates() {
  $('duplicatesPanel').hidden = true;
}

function showDuplicates(duplicates) {
  pendingDuplicates = duplicates;
  $('duplicatesTitle').textContent =
    `Close ${duplicates.length} duplicate ${duplicates.length === 1 ? 'tab' : 'tabs'}?`;
  $('duplicatesList').replaceChildren(...duplicates.map(tab => {
    const item = document.createElement('li');
    item.textContent = tab.title;
    item.title = tab.url;
    return item;
  }));
  $('duplicatesPanel').hidden = false;
}

// ---------- Botones ----------

$('organizeBtn').addEventListener('click', () => run(async () => {
  await saveSettings();
  const settings = readSettings();
  const { grouped } = await send('organizeTabs', {
    includeGrouped: $('includeGrouped').checked,
    threshold: settings.savedThreshold,
    minTabs: settings.savedMinTabs,
    customGroups: settings.savedCustomGroups
  });
  return grouped === 0 ? 'No similar tabs to group.' : `${grouped} ${grouped === 1 ? 'tab' : 'tabs'} grouped.`;
}));

$('sortAlphabeticallyBtn').addEventListener('click', () => run(() => send('sortAlphabetically')));
$('collapseGroupsBtn').addEventListener('click', () => run(() => send('collapseGroups')));
$('ungroupAllBtn').addEventListener('click', () => run(() => send('ungroupAll')));
$('undoBtn').addEventListener('click', () => run(async () => {
  const { undone } = await send('undo');
  return undone ? 'Last change undone.' : 'Nothing to undo.';
}));

$('dedupTabsBtn').addEventListener('click', () => run(async () => {
  const duplicates = await send('findDuplicates');
  if (duplicates.length === 0) return 'No duplicate tabs.';
  showDuplicates(duplicates);
}));
$('confirmDuplicatesBtn').addEventListener('click', () => run(async () => {
  const { closed } = await send('closeDuplicates', { tabIds: pendingDuplicates.map(tab => tab.id) });
  return `${closed} duplicate ${closed === 1 ? 'tab' : 'tabs'} closed.`;
}));
$('cancelDuplicatesBtn').addEventListener('click', hideDuplicates);

$('configureShortcutBtn').addEventListener('click', () => {
  chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
});

const commands = await chrome.commands.getAll();
$('shortcutDisplay').textContent =
  commands.find(command => command.name === 'organize-tabs-shortcut')?.shortcut || 'Unassigned';

await refresh();
