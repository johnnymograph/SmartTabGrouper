import { setupCardWidth } from './card-width.js';
import { loadKeptGroups } from './kept-groups.js';
import { describeClose, describeOrganize, describeUndo, send } from './messages.js';
import { setupRaindrop, setupRaindropSettings } from './raindrop-view.js';
import { compileRules, loadRules, upsertRule } from './rules.js';
import { NO_GROUP } from './settings.js';
import { flushRules, showSettings, startRule } from './settings-view.js';
import { describeUse, isSleeping, shortAge } from './tab-use.js';
import { compareGroups, groupName, normalizeText, parseSite } from './text-utils.js';
import { setupTransfer } from './transfer-view.js';

const $ = id => document.getElementById(id);
const board = $('board');
const menu = $('menu');
const ownTab = await chrome.tabs.getCurrent();

let windows = [];          // [{ id, tabs, groups }]
const selected = new Set(); // ids de pestañas
let lastChecked = null;    // para seleccionar un rango con Shift
let draggedIds = null;
let renderPending = false;
let organizingId = null;   // ventana que se está organizando
let isKept = () => false;  // grupos que Organize no cambia

// ---------- Utilidades ----------

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const tabName = tab => tab.title || tab.url || tab.pendingUrl || 'Untitled tab';
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const allTabs = () => windows.flatMap(window => window.tabs);

function showError(error) {
  console.error(error);
  $('message').textContent = 'That change could not be made. Please try again.';
  $('message').hidden = false;
}

// Ejecuta una acción y muestra siempre el estado real del navegador al terminar.
// Devuelve si se completó.
async function perform(task) {
  $('message').hidden = true;
  hideToast(); // su acción se refiere al cambio anterior
  let done = true;
  try {
    await task();
  } catch (error) {
    done = false;
    showError(error);
  }
  await refresh().catch(showError);
  return done;
}

// Aviso pequeño que se cierra solo, con una acción opcional: { label, run }
const TOAST_MS = 9000;
let toastTimer = null;
function hideToast() {
  clearTimeout(toastTimer);
  $('toast').hidden = true;
}
function showToast(text, action) {
  clearTimeout(toastTimer);
  $('toastText').textContent = text;
  $('toastAction').hidden = !action;
  if (action) {
    $('toastAction').textContent = action.label;
    $('toastAction').onclick = () => {
      hideToast();
      action.run();
    };
  }
  $('toast').hidden = false;
  toastTimer = setTimeout(hideToast, TOAST_MS);
}
// Para los cambios fáciles de pulsar sin querer
const showUndoToast = text => showToast(text, { label: 'Undo', run: undo });
$('toastClose').addEventListener('click', hideToast);
for (const name of ['mouseenter', 'focusin']) $('toast').addEventListener(name, () => clearTimeout(toastTimer));
$('toast').addEventListener('mouseleave', () => { toastTimer = setTimeout(hideToast, TOAST_MS); });

// ---------- Datos ----------

async function loadWindows() {
  const [openWindows, groups, kept] = await Promise.all([
    chrome.windows.getAll({ populate: true, windowTypes: ['normal'] }),
    chrome.tabGroups.query({}),
    loadKeptGroups()
  ]);
  isKept = kept;
  windows = openWindows
    .filter(window => window.incognito === ownTab.incognito)
    .sort((a, b) => Number(b.id === ownTab.windowId) - Number(a.id === ownTab.windowId))
    .map(window => ({
      id: window.id,
      tabs: window.tabs.filter(tab => tab.id !== ownTab.id),
      groups: groups.filter(group => group.windowId === window.id).sort(compareGroups)
    }));

  const ids = new Set(allTabs().filter(tab => !tab.pinned).map(tab => tab.id));
  for (const id of selected) if (!ids.has(id)) selected.delete(id);
}

async function refresh() {
  await loadWindows();
  render();
  await transfer.sync();
  $('undoBtn').disabled = !(await send('canUndo'));
}

// Los cambios hechos en el navegador llegan en ráfagas y se muestran juntos
let refreshTimer = null;
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    // Redibujar durante un arrastre lo cancelaría
    if (draggedIds) renderPending = true;
    else refresh().catch(showError);
  }, 150);
}

// ---------- Dibujo ----------

function getFilter() {
  const terms = normalizeText($('search').value).split(/\s+/).filter(Boolean);
  return (tab, group) => {
    const text = normalizeText(`${tab.title || ''} ${tab.url || ''} ${group?.title || ''}`);
    return terms.every(term => text.includes(term));
  };
}

function createTab(tab) {
  const row = element('li', 'tab');
  row.dataset.tabId = tab.id;
  row.title = [tab.title, tab.url, describeUse(tab)].filter(Boolean).join('\n');
  row.classList.toggle('sleeping', isSleeping(tab));

  if (!tab.pinned) {
    row.draggable = true;
    row.classList.toggle('selected', selected.has(tab.id));
    const checkbox = element('input');
    checkbox.type = 'checkbox';
    checkbox.checked = selected.has(tab.id);
    checkbox.dataset.focusKey = `check-${tab.id}`;
    checkbox.setAttribute('aria-label', `Select ${tabName(tab)}`);
    row.append(checkbox);
  }

  const icon = element('img');
  icon.alt = '';
  icon.addEventListener('error', () => { icon.style.visibility = 'hidden'; });
  if (tab.favIconUrl) icon.src = tab.favIconUrl;
  else icon.style.visibility = 'hidden';

  const open = element('button', 'open', tabName(tab));
  open.dataset.focusKey = `open-${tab.id}`;
  row.append(icon, open);

  const muted = Boolean(tab.mutedInfo?.muted);
  if (muted || tab.audible) {
    const sound = element('button', 'sound', muted ? '🔇' : '🔊');
    sound.title = muted ? 'Unmute tab' : 'Mute tab';
    sound.setAttribute('aria-label', sound.title);
    row.append(sound);
  }

  const age = shortAge(tab);
  if (age) row.append(element('span', 'age', age));

  const close = element('button', 'close', '✕');
  close.title = 'Close tab';
  close.setAttribute('aria-label', `Close ${tabName(tab)}`);
  row.append(close);
  return row;
}

function createColumn({ key, name, color, windowId, groupId, tabs, total, isGroup, kept }) {
  const column = element('section', 'column');
  column.dataset.windowId = windowId;
  if (groupId !== undefined) column.dataset.groupId = groupId;

  const header = element('div', 'column-header');
  if (isGroup) header.dataset.color = color;
  // Al buscar, marca solo las pestañas que se ven
  const selectable = tabs.filter(tab => !tab.pinned);
  if (selectable.length > 0) {
    const count = selectable.filter(tab => selected.has(tab.id)).length;
    const checkbox = element('input');
    checkbox.type = 'checkbox';
    checkbox.checked = count === selectable.length;
    checkbox.indeterminate = count > 0 && !checkbox.checked;
    checkbox.dataset.focusKey = `check-${key}`;
    checkbox.title = checkbox.checked ? 'Deselect all tabs' : 'Select all tabs';
    checkbox.setAttribute('aria-label', `Select all tabs in ${name}`);
    header.append(checkbox);
  }
  const label = element('span', 'name', name);
  label.title = name;
  header.append(label, element('span', 'count', tabs.length === total ? total : `${tabs.length} of ${total}`));
  if (kept) {
    const lock = element('span', 'kept', '🔒');
    lock.title = 'Organize doesn’t change this group';
    lock.setAttribute('role', 'img');
    lock.setAttribute('aria-label', lock.title);
    header.append(lock);
  }
  if (isGroup) {
    const more = element('button', 'more', '⋯');
    more.dataset.focusKey = `more-${groupId}`;
    more.setAttribute('aria-label', `Options for ${name}`);
    header.append(more);
  }

  const list = element('ul', 'tabs');
  list.dataset.scrollKey = key;
  list.append(...tabs.map(createTab));
  column.append(header, list);
  return column;
}

function createWindow(window, matches, searching) {
  const groupById = new Map(window.groups.map(group => [group.id, group]));
  const visible = window.tabs.filter(tab => matches(tab, groupById.get(tab.groupId)));
  if (searching && visible.length === 0) return null;

  const section = element('section', 'window');
  if (windows.length > 1) {
    const name = window.id === ownTab.windowId ? 'This window' : `Window ${windows.indexOf(window) + 1}`;
    const title = element('div', 'window-title');
    const organize = element('button', 'organize', organizingId === window.id ? 'Organizing…' : 'Organize this window');
    organize.dataset.windowId = window.id;
    organize.dataset.focusKey = `organize-${window.id}`;
    organize.disabled = organizingId !== null;
    title.append(element('h2', '', `${name} · ${plural(window.tabs.length, 'tab')}`), organize);
    section.append(title);
  }

  const loose = element('div', 'loose');
  const newGroup = element('button', 'new-group', selected.size > 0
    ? `New group with ${plural(selected.size, 'tab')}`
    : 'Drop tabs here to create a group');
  newGroup.dataset.windowId = window.id;
  newGroup.dataset.focusKey = `new-${window.id}`;
  loose.append(newGroup);

  const isLoose = tab => !tab.pinned && tab.groupId === NO_GROUP;
  loose.append(createColumn({
    key: `loose-${window.id}`,
    name: 'Ungrouped',
    windowId: window.id,
    groupId: NO_GROUP,
    tabs: visible.filter(isLoose),
    total: window.tabs.filter(isLoose).length
  }));
  const pinned = window.tabs.filter(tab => tab.pinned);
  const visiblePinned = visible.filter(tab => tab.pinned);
  if (visiblePinned.length > 0) {
    loose.append(createColumn({
      key: `pinned-${window.id}`, name: 'Pinned', windowId: window.id, tabs: visiblePinned, total: pinned.length
    }));
  }

  const columns = window.groups.map(group => {
    const inGroup = tab => tab.groupId === group.id;
    return {
      key: `group-${group.id}`,
      name: groupName(group),
      color: group.color,
      kept: isKept(group),
      windowId: window.id,
      groupId: group.id,
      tabs: visible.filter(inGroup),
      total: window.tabs.filter(inGroup).length,
      isGroup: true
    };
  });
  // Al buscar, los grupos sin resultados quedan al final: siguen sirviendo como destino
  if (searching) columns.sort((a, b) => Number(b.tabs.length > 0) - Number(a.tabs.length > 0));
  const groups = element('div', 'groups');
  groups.append(...columns.map(createColumn));
  if (columns.length === 0) {
    groups.append(element('p', 'empty', 'No groups in this window yet. Drag tabs to the dashed box to create one.'));
  }

  const body = element('div', 'window-body');
  body.append(loose, groups);
  section.append(body);
  return section;
}

function render() {
  // Conserva la posición y el foco, porque el tablero se dibuja entero
  const scroll = new Map([...board.querySelectorAll('[data-scroll-key]')].map(list => [list.dataset.scrollKey, list.scrollTop]));
  const focusKey = board.contains(document.activeElement) ? document.activeElement.dataset.focusKey : null;

  const searching = $('search').value.trim() !== '';
  const sections = windows.map(window => createWindow(window, getFilter(), searching)).filter(Boolean);
  if (sections.length === 0) {
    sections.push(element('p', 'window empty', 'No tabs found. Try a shorter search.'));
  }
  board.replaceChildren(...sections);

  for (const list of board.querySelectorAll('[data-scroll-key]')) list.scrollTop = scroll.get(list.dataset.scrollKey) ?? 0;
  if (focusKey) board.querySelector(`[data-focus-key="${focusKey}"]`)?.focus({ preventScroll: true });

  const groupCount = windows.reduce((sum, window) => sum + window.groups.length, 0);
  $('summary').textContent = searching
    ? `${board.querySelectorAll('.tab').length} of ${plural(allTabs().length, 'tab')}`
    : `${plural(allTabs().length, 'tab')} · ${plural(groupCount, 'group')}`;
  // Con varias ventanas, cada una tiene su propio botón
  $('organizeBtn').hidden = windows.length > 1;
  $('organizeBtn').disabled = organizingId !== null;
  $('organizeBtn').textContent = organizingId === null ? 'Organize tabs' : 'Organizing…';
  renderSelection();
}

function renderSelection() {
  document.body.classList.toggle('selecting', selected.size > 0);
  $('selectionBar').hidden = selected.size === 0 || board.hidden;
  $('closeBtn').textContent = selected.size > 1 ? `Close ${selected.size} tabs…` : 'Close tab';
  $('selectionCount').textContent = `${plural(selected.size, 'tab')} selected`;
}

// ---------- Selección ----------

const tabIdOf = node => Number(node.closest('.tab').dataset.tabId);
const visibleIds = () => [...board.querySelectorAll('.tab[draggable="true"]')].map(tabIdOf);

function setSelected(ids, value) {
  for (const id of ids) {
    if (value) selected.add(id);
    else selected.delete(id);
  }
  render();
}

function clearSelection() {
  selected.clear();
  lastChecked = null;
  render();
}

// En el orden en que se ven en las ventanas
const inBoardOrder = ids => allTabs().map(tab => tab.id).filter(id => ids.has(id));

// ---------- Acciones ----------

// Sitio que comparten todas las pestañas: el host, o el dominio si los hosts difieren
function sharedSite(tabs) {
  if (tabs.length === 0 || !tabs.every(tab => /^https?:/.test(tab.url || ''))) return null;
  const sites = tabs.map(tab => parseSite(tab.url));
  for (const key of ['host', 'domain']) {
    if (sites.every(site => site[key] === sites[0][key])) return sites[0][key];
  }
  return null;
}

async function saveRule(rule, text) {
  try {
    await flushRules();
    await upsertRule(rule);
    showToast(text, { label: 'See rules', run: () => { location.hash = '#settings'; } });
  } catch (error) {
    console.error(error);
    showToast('The rule could not be saved. If you have many, delete some and try again.');
  }
}

const saveGroupRule = (site, group) =>
  saveRule({ type: 'site', value: site, action: 'group', group }, `${site} will always go to ${group}.`);

// Tras mover pestañas a un grupo, ofrece repetirlo siempre, salvo que ya haya una regla para ese sitio
async function offerRule(tabs, group) {
  const site = sharedSite(tabs);
  if (!site || !group) return;
  const { resolve } = compileRules(await loadRules());
  if (tabs.some(tab => resolve(tab).siteRule)) return;
  showToast(`Moved to ${group}.`, { label: `Always put ${site} here`, run: () => saveGroupRule(site, group) });
}

async function moveTabs(tabIds, target) {
  const tabs = allTabs().filter(tab => tabIds.includes(tab.id));
  const group = windows.flatMap(window => window.groups).find(item => item.id === target.groupId);
  // Reordenar dentro del mismo grupo no es una corrección
  const changesGroup = target.newGroupTitle || tabs.some(tab => tab.groupId !== target.groupId);
  const done = await perform(async () => {
    await send('moveTabs', { tabIds, ...target });
    selected.clear();
    lastChecked = null;
  });
  if (done && changesGroup) await offerRule(tabs, target.newGroupTitle || group?.title);
}

// Devuelve el nombre escrito, o null si se cancela
function askName({ label, submit, value = '', suggestGroups = false }) {
  const dialog = $('nameDialog');
  const names = new Set(windows.flatMap(window => window.groups).map(group => group.title).filter(Boolean));
  $('nameOptions').replaceChildren(...(suggestGroups ? [...names].map(name => new Option(name, name)) : []));
  $('nameLabel').textContent = label;
  $('nameSubmit').textContent = submit;
  $('nameInput').value = value;
  dialog.returnValue = '';
  dialog.showModal();
  $('nameInput').select();
  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      resolve(dialog.returnValue === 'ok' ? $('nameInput').value.trim() : null);
    }, { once: true });
  });
}
$('nameSubmit').value = 'ok';
$('nameCancel').addEventListener('click', () => $('nameDialog').close(''));

async function createGroup(tabIds, windowId) {
  const title = await askName({ label: `Name for the new group (${plural(tabIds.length, 'tab')})`, submit: 'Create group' });
  if (title !== null) await moveTabs(tabIds, { windowId, newGroupTitle: title });
}

async function goToTab(tabId) {
  const tab = await chrome.tabs.update(tabId, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true });
}

const transfer = setupTransfer({
  windowId: ownTab.windowId,
  goToTab,
  showToast,
  onError: showError,
  onCopied: clearSelection
});
const copyTabs = tabIds => transfer.startCopy(tabIds).catch(showError);

const raindrop = setupRaindrop({ showToast, onSaved: finishRaindrop });
const sendToRaindrop = (tabIds, name) => raindrop.start(tabIds, name).catch(showError);

async function finishRaindrop({ tabs, count, name, close }) {
  const text = count > 0
    ? `${plural(count, 'tab')} saved to ${name}.`
    : `${tabs.length === 1 ? 'This tab was' : 'These tabs were'} already in Raindrop.`;
  let result = { closed: 0, open: 0 };
  const done = await perform(async () => {
    selected.clear();
    lastChecked = null;
    if (!close) return;
    // Una pestaña que cambió de página durante el envío no está guardada: se queda abierta
    const urls = new Map(tabs.map(tab => [tab.id, tab.url]));
    const tabIds = (await chrome.tabs.query({})).filter(tab => urls.get(tab.id) === tab.url).map(tab => tab.id);
    if (tabIds.length > 0) result = await send('closeTabs', { tabIds });
  });
  if (!done) return;
  // Reabre las pestañas; los enlaces siguen en Raindrop
  if (result.closed > 0) showToast(`${text} ${describeClose(result)}`, { label: 'Reopen tabs', run: undo });
  else showToast(result.open > 0 ? `${text} ${describeClose(result)}` : text);
}

// ---------- Menús ----------

// items: [{ label, color, action }]
function openMenu(items, x, y) {
  menu.replaceChildren(...items.map(({ label, color, action }) => {
    const item = element('button');
    item.setAttribute('role', 'menuitem');
    if (color) {
      const dot = element('span', 'dot');
      dot.dataset.color = color;
      item.append(dot);
    }
    item.append(element('span', '', label));
    item.addEventListener('click', () => {
      menu.hidePopover();
      action();
    });
    return item;
  }));
  menu.hidePopover();
  menu.showPopover();
  const { width, height } = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x, innerWidth - width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, innerHeight - height - 8))}px`;
  menu.querySelector('button')?.focus();
}

menu.addEventListener('keydown', event => {
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  if (!step) return;
  event.preventDefault();
  const items = [...menu.querySelectorAll('button')];
  items.at((items.indexOf(document.activeElement) + step) % items.length).focus();
});

function openMoveMenu(tabIds, x, y) {
  const tabs = allTabs().filter(tab => tabIds.includes(tab.id));
  const windowId = tabs[0]?.windowId ?? ownTab.windowId;
  // Si todas están ya en un grupo, ese grupo no es un destino
  const current = tabs.every(tab => tab.groupId === tabs[0].groupId) ? tabs[0]?.groupId : undefined;
  const items = windows.flatMap(window => window.groups
    .filter(group => group.id !== current)
    .map(group => ({
      label: groupName(group) + (window.id === windowId ? '' : ' (other window)'),
      color: group.color,
      action: () => moveTabs(tabIds, { windowId: window.id, groupId: group.id })
    })));
  openMenu([{ label: 'New group…', action: () => createGroup(tabIds, windowId) }, ...items], x, y);
}

async function removeFromGroup(tabIds) {
  let result;
  const done = await perform(async () => {
    result = await send('ungroupTabs', { tabIds });
    selected.clear();
    lastChecked = null;
  });
  if (done && result.ungrouped > 0) showUndoToast(`${plural(result.ungrouped, 'tab')} ungrouped.`);
}

// Solo lo que no se hace ya con un clic o arrastrando
function openTabMenu(tabId, x, y) {
  const tabIds = selected.has(tabId) ? inBoardOrder(selected) : [tabId];
  const tabs = allTabs().filter(tab => tabIds.includes(tab.id));
  const what = tabIds.length > 1 ? `${tabIds.length} tabs` : 'tab';
  const items = [];
  if (tabs.every(tab => !tab.pinned)) {
    items.push(
      { label: `Move ${what} to group…`, action: () => openMoveMenu(tabIds, x, y) },
      { label: `Send ${what} to Raindrop…`, action: () => sendToRaindrop(tabIds) },
      { label: `Copy ${what} to another profile…`, action: () => copyTabs(tabIds) }
    );
  }
  const site = sharedSite(tabs);
  if (site) items.push({ label: `Rule for ${site}…`, action: () => openRuleMenu(site, tabs, x, y) });
  if (items.length > 0) openMenu(items, x, y);
}

function openRuleMenu(site, tabs, x, y) {
  const groups = windows.flatMap(window => window.groups);
  const current = groups.find(group => tabs.every(tab => tab.groupId === group.id))?.title;
  const items = current ? [{ label: `Always group in ${current}`, action: () => saveGroupRule(site, current) }] : [];
  openMenu([
    ...items,
    {
      label: current ? 'Always group in another group…' : 'Always group in…',
      action: async () => {
        const group = await askName({ label: `Group for ${site}`, submit: 'Save rule', suggestGroups: true });
        if (group) await saveGroupRule(site, group);
      }
    },
    {
      label: 'Never group',
      action: () => saveRule({ type: 'site', value: site, action: 'never', group: '' }, `${site} will never be grouped.`)
    },
    {
      label: 'Group by topic, ignore the name',
      action: () => saveRule(
        { type: 'site', value: site, action: 'ignore', group: '' }, `${site} tabs will be grouped by topic only.`)
    }
  ], x, y);
}

// Cerrar varias a la vez pide confirmación en el mismo menú
function closeTabs(tabIds, x, y) {
  const close = async () => {
    let result;
    const done = await perform(async () => { result = await send('closeTabs', { tabIds }); });
    if (done) (result.closed > 0 ? showUndoToast : showToast)(describeClose(result));
  };
  if (tabIds.length === 1) {
    close();
    return;
  }
  openMenu([
    { label: 'Cancel', action: () => {} },
    { label: `Yes, close ${tabIds.length} tabs`, action: close }
  ], x, y);
}

async function undo() {
  let result;
  const done = await perform(async () => { result = await send('undo'); });
  if (done) showToast(describeUndo(result));
}

async function organize(windowId) {
  let result;
  organizingId = windowId;
  render();
  const done = await perform(async () => {
    try {
      result = await send('organizeTabs', { windowId });
    } finally {
      organizingId = null;
    }
  });
  if (done) showToast(describeOrganize(result));
}

async function renameGroup(group) {
  const title = await askName({ label: 'Group name', submit: 'Rename', value: group.title || '' });
  if (title === null || title === (group.title || '')) return;
  const done = await perform(() => send('renameGroup', { groupId: group.id, title }));
  if (done) showUndoToast(title ? `Group renamed to ${title}.` : 'Group name removed.');
}

async function keepGroup(group) {
  let { title } = group;
  // Sin nombre, la protección se perdería al reiniciar el navegador
  if (!title) {
    title = await askName({ label: 'Name this group to keep it as is', submit: 'Keep group' });
    if (!title) return;
  }
  const done = await perform(() => send('setGroupKept', { groupId: group.id, kept: true, title }));
  if (done) showUndoToast(`Organize won’t change ${title}. Only a rule or topic for this group can add tabs to it.`);
}

async function releaseGroup(group) {
  const done = await perform(() => send('setGroupKept', { groupId: group.id, kept: false }));
  if (done) showUndoToast(`Organize can change ${groupName(group)} again.`);
}

function openGroupMenu(groupId, x, y) {
  const group = windows.flatMap(window => window.groups).find(item => item.id === groupId);
  if (!group) return;
  const tabIds = allTabs().filter(tab => tab.groupId === groupId).map(tab => tab.id);
  openMenu([
    { label: 'Rename group…', action: () => renameGroup(group) },
    isKept(group)
      ? { label: 'Let Organize change this group', action: () => releaseGroup(group) }
      : { label: 'Keep this group as is', action: () => keepGroup(group) },
    { label: 'Send group to Raindrop…', action: () => sendToRaindrop(tabIds, group.title) },
    { label: 'Copy group to another profile…', action: () => copyTabs(tabIds) },
    { label: 'Ungroup tabs', action: () => removeFromGroup(tabIds) },
    { label: tabIds.length > 1 ? `Close group (${tabIds.length} tabs)…` : 'Close group', action: () => closeTabs(tabIds, x, y) }
  ], x, y);
}

// ---------- Eventos del tablero ----------

board.addEventListener('click', event => {
  const { target } = event;
  if (target.matches('.tab input')) {
    const id = tabIdOf(target);
    const ids = visibleIds();
    const from = ids.indexOf(lastChecked);
    const to = ids.indexOf(id);
    const range = event.shiftKey && from !== -1 ? ids.slice(Math.min(from, to), Math.max(from, to) + 1) : [id];
    lastChecked = id;
    setSelected(range, target.checked);
  } else if (target.matches('.column-header input')) {
    const rows = target.closest('.column').querySelectorAll('.tab');
    setSelected([...rows].map(tabIdOf), target.checked);
  } else if (target.closest('.open')) {
    perform(() => goToTab(tabIdOf(target)));
  } else if (target.closest('.close')) {
    closeTabs([tabIdOf(target)]);
  } else if (target.closest('.sound')) {
    const tab = allTabs().find(item => item.id === tabIdOf(target));
    perform(() => chrome.tabs.update(tab.id, { muted: !tab.mutedInfo?.muted }));
  } else if (target.closest('.more')) {
    const { left, bottom } = target.getBoundingClientRect();
    openGroupMenu(Number(target.closest('.column').dataset.groupId), left, bottom + 4);
  } else if (target.closest('.organize')) {
    organize(Number(target.dataset.windowId));
  } else if (target.closest('.new-group') && selected.size > 0) {
    createGroup(inBoardOrder(selected), Number(target.closest('.new-group').dataset.windowId));
  }
});

board.addEventListener('contextmenu', event => {
  const tab = event.target.closest('.tab');
  const header = event.target.closest('.groups .column-header');
  if (!tab && !header) return;
  event.preventDefault();
  if (tab) openTabMenu(tabIdOf(tab), event.clientX, event.clientY);
  else openGroupMenu(Number(header.closest('.column').dataset.groupId), event.clientX, event.clientY);
});

// ---------- Arrastrar y soltar ----------

function clearDropMarks() {
  board.querySelectorAll('.drop-target, .drop-before').forEach(node => node.classList.remove('drop-target', 'drop-before'));
}

// Columna o recuadro bajo el puntero, y la pestaña ante la que se insertaría
function findDrop(event) {
  const newGroup = event.target.closest('.new-group');
  if (newGroup) return { node: newGroup, windowId: Number(newGroup.dataset.windowId), isNew: true };
  const column = event.target.closest('.column[data-group-id]');
  if (!column) return null;
  // Sobre el título del grupo, las pestañas se añaden al final
  const before = event.target.closest('.column-header') ? undefined : [...column.querySelectorAll('.tab')]
    .filter(row => !draggedIds.includes(tabIdOf(row)))
    .find(row => {
      const { top, height } = row.getBoundingClientRect();
      return event.clientY < top + height / 2;
    });
  return { node: column, before, windowId: Number(column.dataset.windowId), groupId: Number(column.dataset.groupId) };
}

board.addEventListener('dragstart', event => {
  const row = event.target.closest?.('.tab[draggable="true"]');
  if (!row) return;
  const id = tabIdOf(row);
  draggedIds = selected.has(id) ? inBoardOrder(selected) : [id];
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', '');
  if (draggedIds.length > 1) {
    const badge = element('div', 'primary', plural(draggedIds.length, 'tab'));
    badge.style.cssText = 'position:fixed;top:-100px;padding:6px 12px;border-radius:6px;background:#2563eb;color:#fff';
    document.body.append(badge);
    event.dataTransfer.setDragImage(badge, 0, 0);
    setTimeout(() => badge.remove());
  }
  // Tras un instante, para que la imagen del arrastre no salga atenuada
  setTimeout(() => {
    board.querySelectorAll('.tab').forEach(node => {
      node.classList.toggle('dragging', Boolean(draggedIds?.includes(tabIdOf(node))));
    });
  });
});

board.addEventListener('dragover', event => {
  if (!draggedIds) return;
  const drop = findDrop(event);
  clearDropMarks();
  if (!drop) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
  drop.node.classList.add('drop-target');
  drop.before?.classList.add('drop-before');
});

board.addEventListener('drop', event => {
  if (!draggedIds) return;
  const drop = findDrop(event);
  if (!drop) return;
  event.preventDefault();
  const tabIds = draggedIds;
  draggedIds = null;
  clearDropMarks();
  if (drop.isNew) createGroup(tabIds, drop.windowId);
  else moveTabs(tabIds, {
    windowId: drop.windowId,
    groupId: drop.groupId,
    beforeTabId: drop.before ? tabIdOf(drop.before) : null
  });
});

document.addEventListener('dragend', () => {
  draggedIds = null;
  clearDropMarks();
  board.querySelectorAll('.dragging').forEach(node => node.classList.remove('dragging'));
  if (renderPending) scheduleRefresh();
  renderPending = false;
});

// ---------- Vistas ----------

async function showView() {
  const [view, query] = location.hash.slice(1).split('?');
  const inSettings = view === 'settings';
  $('settings').hidden = !inSettings;
  board.hidden = inSettings;
  $('boardTools').hidden = inSettings;
  $('message').hidden = true;
  hideToast();
  for (const link of document.querySelectorAll('nav a')) {
    if ((link.hash === '#settings') === inSettings) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  if (!inSettings) {
    await flushRules();
    renderSelection();
    if (new URLSearchParams(query).has('paste')) {
      history.replaceState(null, '', '#tabs');
      transfer.showPaste();
    }
    return;
  }
  $('selectionBar').hidden = true;
  await showSettings();
  if (new URLSearchParams(query).has('raindrop')) {
    history.replaceState(null, '', '#settings');
    $('raindropSettings').scrollIntoView({ block: 'center' });
    $('raindropToken').focus({ preventScroll: true });
  }
  const site = new URLSearchParams(query).get('site');
  if (site) {
    // Sin el sitio en la dirección, recargar no vuelve a abrir la regla
    history.replaceState(null, '', '#settings');
    await startRule(site);
  }
}
window.addEventListener('hashchange', () => showView().catch(showError));

// ---------- Cabecera y barra de selección ----------

$('organizeBtn').addEventListener('click', () => organize(ownTab.windowId));
$('search').addEventListener('input', () => {
  lastChecked = null;
  render();
});
$('undoBtn').addEventListener('click', undo);
$('raindropBtn').addEventListener('click', () => sendToRaindrop(inBoardOrder(selected)));
$('copyBtn').addEventListener('click', () => copyTabs(inBoardOrder(selected)));
$('closeBtn').addEventListener('click', event => {
  const { left, top } = event.target.getBoundingClientRect();
  closeTabs(inBoardOrder(selected), left, top);
});
$('clearBtn').addEventListener('click', clearSelection);
$('ungroupBtn').addEventListener('click', () => removeFromGroup(inBoardOrder(selected)));
$('moveBtn').addEventListener('click', event => {
  const { left, top } = event.target.getBoundingClientRect();
  openMoveMenu(inBoardOrder(selected), left, top);
});
document.addEventListener('keydown', event => {
  if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== 'z') return;
  // Con texto en el buscador, Ctrl+Z corrige el texto
  const typing = event.target.matches('input[type="search"], input[type="text"]') && event.target.value !== '';
  if (typing || board.hidden || document.querySelector('dialog[open]')) return;
  event.preventDefault();
  if (!event.repeat) undo();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !menu.matches(':popover-open') && !document.querySelector('dialog[open]') && selected.size > 0) {
    clearSelection();
  }
});

// ---------- Cambios en el navegador ----------

// onActivated: al volver de una pestaña, su antigüedad ya no es la misma
for (const name of ['onCreated', 'onRemoved', 'onMoved', 'onAttached', 'onDetached', 'onReplaced', 'onActivated']) {
  chrome.tabs[name].addListener(scheduleRefresh);
}
chrome.tabs.onUpdated.addListener((tabId, change) => {
  const shown = ['title', 'url', 'favIconUrl', 'audible', 'mutedInfo', 'pinned', 'groupId', 'discarded'];
  if (tabId !== ownTab.id && shown.some(key => key in change)) scheduleRefresh();
});
for (const name of ['onCreated', 'onRemoved', 'onMoved', 'onUpdated']) chrome.tabGroups[name].addListener(scheduleRefresh);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.keptGroups) scheduleRefresh();
});

await setupRaindropSettings().catch(showError);
setupCardWidth(board, document.querySelector('#cardWidth input'));
await refresh().catch(showError);
await showView().catch(showError);
