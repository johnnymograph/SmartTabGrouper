// Pruebas en un Chrome real: las acciones de la extensión sobre pestañas y grupos de verdad
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { launch, sleep } from './browser.js';

let browser;
let board;

before(async () => {
  browser = await launch();
  board = await browser.openPage('board.html');
}, { timeout: 60000 });
after(() => browser?.close());

const send = (action, data = {}) => board.run(async (name, request) => {
  const { send: sendMessage } = await import('./messages.js');
  const windowId = (await chrome.windows.getCurrent()).id;
  return sendMessage(name, { windowId, ...request });
}, action, data);

// Espera a que las pestañas de prueba sean las indicadas y hayan cargado
const waitForTabs = count => board.run(async expected => {
  for (let i = 0; i < 100; i++) {
    const tabs = await chrome.tabs.query({ url: '*://*.test/*' });
    if (tabs.length === expected && tabs.every(tab => tab.status === 'complete' && !tab.title.includes('.test'))) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('Las páginas de prueba no cargaron');
}, count);

async function open(...pages) {
  await board.run(async urls => {
    for (const url of urls) await chrome.tabs.create({ url, active: false });
  }, pages.map(page => `http://${encodeURI(page)}`));
  await waitForTabs(pages.length);
}

// { título de la pestaña: nombre de su grupo, o null }
const state = () => board.run(async () => {
  const groups = new Map((await chrome.tabGroups.query({})).map(group => [group.id, group.title]));
  const tabs = await chrome.tabs.query({ url: '*://*.test/*' });
  return Object.fromEntries(tabs.map(tab => [tab.title, groups.get(tab.groupId) ?? null]));
});

const idsOf = (...titles) => board.run(async names => {
  const tabs = await chrome.tabs.query({});
  return names.map(name => tabs.find(tab => tab.title === name).id);
}, titles);

const group = async (title, ...tabs) => board.run(async (name, tabIds) => {
  const groupId = await chrome.tabs.group({ tabIds });
  await chrome.tabGroups.update(groupId, { title: name });
  return groupId;
}, title, await idsOf(...tabs));

const setRules = rules => board.run(value => chrome.storage.sync.set({ rules: value }), rules);
const savedRules = () => board.run(async () => (await chrome.storage.sync.get('rules')).rules);
const textOf = id => board.run(name => document.getElementById(name).textContent, id);
const click = id => board.run(name => document.getElementById(name).click(), id);

beforeEach(async () => {
  await board.run(async () => {
    const tabs = await chrome.tabs.query({ url: '*://*.test/*' });
    await chrome.tabs.remove(tabs.map(tab => tab.id));
    await chrome.storage.sync.clear();
    await chrome.storage.session.clear();
    await chrome.storage.local.remove('keptGroups');
    location.hash = '#tabs';
  });
  browser.errors.length = 0;
});

test('organiza con reglas y lo deshace', async () => {
  await setRules([
    { type: 'site', value: 'chat.test', action: 'never', group: '' },
    { type: 'site', value: 'roms.test', action: 'group', group: 'Juegos' }
  ]);
  await open('chat.test/Chat', 'roms.test/Zelda', 'a.test/Receta paella', 'b.test/Receta tortilla');
  const initial = await state();
  await send('organizeTabs');
  assert.deepEqual(await state(), {
    Chat: null, Zelda: 'Juegos', 'Receta paella': 'Receta', 'Receta tortilla': 'Receta'
  });
  await send('undo');
  assert.deepEqual(await state(), initial);
  assert.deepEqual(browser.errors, []);
});

test('no cambia un grupo protegido, aunque se renombre', async () => {
  await open('a.test/Receta paella', 'b.test/Receta tortilla', 'c.test/Receta gazpacho');
  const groupId = await group('Cocina', 'Receta paella');
  await send('setGroupKept', { groupId, kept: true });
  await board.run(id => chrome.tabGroups.update(id, { title: 'Mía' }), groupId);
  await sleep(300);
  await send('organizeTabs', { includeGrouped: true });
  assert.deepEqual(await state(), {
    'Receta paella': 'Mía', 'Receta tortilla': 'Receta', 'Receta gazpacho': 'Receta'
  });
});

test('deshace varios cambios seguidos, incluidos los cierres', async () => {
  await open('a.test/Uno', 'b.test/Dos', 'c.test/Tres');
  await group('Números', 'Uno', 'Dos');
  const initial = await state();
  await send('closeTabs', { tabIds: await idsOf('Uno') });
  await send('closeTabs', { tabIds: await idsOf('Dos') });
  await send('moveTabs', { tabIds: await idsOf('Tres'), newGroupTitle: 'Otro' });
  assert.deepEqual(await state(), { Tres: 'Otro' });
  for (let i = 0; i < 3; i++) await send('undo');
  await waitForTabs(3);
  assert.deepEqual(await state(), initial);
  assert.equal(await send('canUndo'), false);
});

test('abre las pestañas copiadas y recrea su grupo', async () => {
  await send('openTabs', {
    sets: [{ group: { title: 'ROMs', color: 'pink' }, tabs: [{ url: 'http://roms.test/Zelda' }] }]
  });
  await waitForTabs(1);
  assert.deepEqual(await state(), { Zelda: 'ROMs' });
});

test('pega reglas en Settings tras confirmarlo', async () => {
  await setRules([{ type: 'site', value: 'mio.test', action: 'never', group: '' }]);
  await board.run(async rule => {
    const { serializeRules } = await import('./rules-file.js');
    location.hash = '#settings';
    await new Promise(resolve => setTimeout(resolve, 400));
    const data = new DataTransfer();
    data.setData('text/plain', serializeRules([rule]));
    document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, { type: 'site', value: 'chat.test', action: 'group', group: 'Chats' });
  await sleep(200);
  assert.equal(await textOf('rulesImportTitle'), 'Add 1 rule?');
  assert.equal((await savedRules()).length, 1);
  await click('rulesImportSubmit');
  await sleep(300);
  assert.deepEqual((await savedRules()).map(rule => rule.value), ['mio.test', 'chat.test']);
  assert.equal(await board.run(() => document.querySelectorAll('#rulesList .rule').length), 2);
  assert.deepEqual(browser.errors, []);
});

test('el navegador acepta el atajo propuesto', async () => {
  const shortcut = await board.run(async () =>
    (await chrome.commands.getAll()).find(command => command.name === 'organize-tabs-shortcut').shortcut);
  assert.notEqual(shortcut, '');
});
