import { describeClose, describeOrganize, describeUndo, openBoard, send as sendMessage } from './messages.js';
import { loadSettings } from './settings.js';
import { setupTabFinder } from './tab-finder.js';
import { parseSite } from './text-utils.js';

const $ = id => document.getElementById(id);
const actionButtons = [...document.querySelectorAll('[data-action]')];

// Recuerda si "More" quedó abierto. Va antes de cualquier espera para que el popup no salte al abrirse.
$('more').open = localStorage.getItem('moreOpen') === 'true';
$('more').addEventListener('toggle', () => localStorage.setItem('moreOpen', $('more').open));

const windowId = (await chrome.windows.getCurrent()).id;
let pendingDuplicates = [];

function showStatus(text, isError = false) {
  $('statusMessage').textContent = text;
  $('statusMessage').classList.toggle('error', isError);
}

const send = (action, data = {}) => sendMessage(action, { windowId, ...data });

async function refresh() {
  const tabs = await chrome.tabs.query({ windowId });
  $('totalTabsCount').textContent = tabs.length;
  $('ungroupedTabsCount').textContent = tabs.filter(tab => tab.groupId === -1).length;
  $('groupsCount').textContent = new Set(tabs.map(tab => tab.groupId).filter(id => id !== -1)).size;
  $('undoBtn').disabled = !(await send('canUndo'));
}

// Ejecuta una acción con los botones bloqueados y actualiza los contadores al terminar
async function run(task, workingText = '') {
  actionButtons.forEach(button => { button.disabled = true; });
  hideDuplicates();
  $('reopenBtn').hidden = true;
  showStatus(workingText);
  try {
    showStatus((await task()) || '');
  } catch (e) {
    console.error(e);
    showStatus('Something went wrong. Please try again.', true);
  }
  actionButtons.forEach(button => { button.disabled = false; });
  await refresh().catch(console.error);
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

function setOrganizing(active) {
  $('organizeBtn').classList.toggle('working', active);
  $('organizeBtn').textContent = active ? 'Organizing…' : 'Organize Tabs';
}

$('organizeBtn').addEventListener('click', () => run(async () => {
  setOrganizing(true);
  if ((await loadSettings()).useModel) showStatus('Comparing your tabs with AI. This can take a few seconds.');
  return describeOrganize(await send('organizeTabs', { includeGrouped: $('includeGrouped').checked }));
}, 'Comparing your tabs.').finally(() => setOrganizing(false)));

$('sortAlphabeticallyBtn').addEventListener('click', () => run(() => send('sortAlphabetically'), 'Sorting groups…'));
$('collapseGroupsBtn').addEventListener('click', () => run(() => send('collapseGroups'), 'Collapsing groups…'));
$('ungroupAllBtn').addEventListener('click', () => run(() => send('ungroupAll'), 'Ungrouping tabs…'));
const undo = () => run(async () => describeUndo(await send('undo')), 'Undoing…');
$('undoBtn').addEventListener('click', undo);
$('reopenBtn').addEventListener('click', undo);

$('dedupTabsBtn').addEventListener('click', () => run(async () => {
  const duplicates = await send('findDuplicates');
  if (duplicates.length === 0) return 'No duplicate tabs.';
  showDuplicates(duplicates);
}));
$('confirmDuplicatesBtn').addEventListener('click', () => run(async () => {
  const result = await send('closeDuplicates', { tabIds: pendingDuplicates.map(tab => tab.id) });
  $('reopenBtn').hidden = result.closed === 0;
  return describeClose(result);
}));
$('cancelDuplicatesBtn').addEventListener('click', hideDuplicates);

setupTabFinder($('finderInput'), $('finderResults'), {
  onError: error => {
    console.error(error);
    showStatus('That tab or group is no longer available.', true);
  },
  onChange: refresh
});

async function openAndClose(hash) {
  await openBoard(hash);
  window.close();
}
$('boardBtn').addEventListener('click', () => openAndClose('#tabs'));
$('pasteTabsBtn').addEventListener('click', () => openAndClose('#tabs?paste=1'));
$('settingsBtn').addEventListener('click', () => openAndClose('#settings'));

// Solo las páginas web pueden tener una regla de sitio
const [activeTab] = await chrome.tabs.query({ active: true, windowId });
if (/^https?:/.test(activeTab?.url || '')) {
  const { host } = parseSite(activeTab.url);
  $('siteRuleBtn').hidden = false;
  $('siteRuleBtn').title = `Choose how ${host} is grouped`;
  $('siteRuleBtn').addEventListener('click', () => openAndClose(`#settings?site=${encodeURIComponent(host)}`));
}

await refresh();
