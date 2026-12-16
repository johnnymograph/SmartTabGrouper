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
const savedTopics = () => board.run(async () => (await chrome.storage.sync.get('topics')).topics);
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

test('el checkbox del encabezado marca y desmarca el grupo', async () => {
  await open('a.test/Uno', 'b.test/Dos', 'c.test/Tres');
  const groupId = await group('Números', 'Uno', 'Dos');
  await sleep(500);
  // Pulsa un checkbox y devuelve cómo queda el encabezado y qué pestañas están marcadas
  const toggle = selector => board.run(async (id, target) => {
    const column = () => document.querySelector(`.column[data-group-id="${id}"]`);
    column().querySelector(target).click();
    const { checked, indeterminate } = column().querySelector('.column-header input');
    const titles = [...document.querySelectorAll('.tab.selected .open')].map(node => node.textContent).sort();
    return { checked, indeterminate, titles };
  }, groupId, selector);
  const search = text => board.run(value => {
    const input = document.getElementById('search');
    input.value = value;
    input.dispatchEvent(new Event('input'));
  }, text);
  const header = '.column-header input';

  assert.deepEqual(await toggle(header), { checked: true, indeterminate: false, titles: ['Dos', 'Uno'] });
  assert.deepEqual(await toggle('.tab input'), { checked: false, indeterminate: true, titles: ['Dos'] });
  assert.deepEqual(await toggle(header), { checked: true, indeterminate: false, titles: ['Dos', 'Uno'] });
  assert.deepEqual(await toggle(header), { checked: false, indeterminate: false, titles: [] });

  await search('uno');
  assert.deepEqual(await toggle(header), { checked: true, indeterminate: false, titles: ['Uno'] });
  await search('');
  assert.deepEqual(await toggle(header), { checked: true, indeterminate: false, titles: ['Dos', 'Uno'] });
  await click('clearBtn');
  assert.deepEqual(browser.errors, []);
});

test('abre las pestañas copiadas y recrea su grupo', async () => {
  await send('openTabs', {
    sets: [{ group: { title: 'ROMs', color: 'pink' }, tabs: [{ url: 'http://roms.test/Zelda' }] }]
  });
  await waitForTabs(1);
  assert.deepEqual(await state(), { Zelda: 'ROMs' });
});

test('organiza por temas aunque haya una sola pestaña, y lo deshace', async () => {
  await board.run(value => chrome.storage.sync.set({ topics: value }), [
    { name: 'Linux', words: ['ubuntu'] }, { name: '3D', words: ['blender'] }
  ]);
  await setRules([{ type: 'site', value: 'chat.test', action: 'never', group: '' }]);
  await open('a.test/Instalar Ubuntu', 'b.test/Blender donut', 'chat.test/Ubuntu chat', 'c.test/Receta paella', 'd.test/Receta tortilla');
  const initial = await state();
  await send('organizeTabs');
  assert.deepEqual(await state(), {
    'Instalar Ubuntu': 'Linux', 'Blender donut': '3D', 'Ubuntu chat': null, 'Receta paella': 'Receta', 'Receta tortilla': 'Receta'
  });
  await send('undo');
  assert.deepEqual(await state(), initial);
  assert.deepEqual(browser.errors, []);
});

test('edita, ordena y borra temas en Settings', async () => {
  await board.run(() => { location.hash = '#settings'; });
  await sleep(300);
  const type = (row, field, text) => board.run((index, position, value) => {
    const input = document.querySelectorAll('#topicsList .rule')[index].querySelectorAll('input')[position];
    input.value = value;
    input.dispatchEvent(new Event('input'));
  }, row, field, text);
  await click('addTopicBtn');
  await sleep(200);
  await type(0, 1, 'ubuntu, debian');
  assert.equal(await textOf('topicsStatus'), '1 incomplete topic is not saved yet.');
  await type(0, 0, 'Linux');
  await sleep(700);
  await click('addTopicBtn');
  await sleep(200);
  await type(1, 0, '3D');
  await sleep(700);
  assert.deepEqual(await savedTopics(), [{ name: 'Linux', words: ['ubuntu', 'debian'] }, { name: '3D', words: [] }]);
  await board.run(() => document.querySelectorAll('#topicsList .move-up')[1].click());
  await sleep(700);
  assert.deepEqual((await savedTopics()).map(topic => topic.name), ['3D', 'Linux']);
  await board.run(() => document.querySelector('#topicsList .rule-actions button:last-child').click());
  await sleep(700);
  assert.deepEqual((await savedTopics()).map(topic => topic.name), ['Linux']);
  assert.deepEqual(browser.errors, []);
});

test('convierte en temas las reglas de palabra guardadas, y las listas antiguas', async () => {
  const load = () => board.run(async () => {
    const { loadRules, loadTopics } = await import('./rules.js');
    const [rules, topics] = [await loadRules(), await loadTopics()];
    return { rules: rules.map(rule => rule.value), topics, keys: Object.keys(await chrome.storage.sync.get()).sort() };
  });
  await setRules([
    { type: 'word', value: 'blender', action: 'group', group: '3D' },
    { type: 'site', value: 'a.test', action: 'never', group: '' },
    { type: 'word', value: 'maya', action: 'group', group: '3D' }
  ]);
  assert.deepEqual(await load(), { rules: ['a.test'], topics: [{ name: '3D', words: ['blender', 'maya'] }], keys: ['rules', 'topics'] });
  await board.run(async () => {
    await chrome.storage.sync.clear();
    await chrome.storage.sync.set({ savedCustomGroups: 'IA: chatgpt, claude', savedIgnoredWords: 'youtube' });
  });
  assert.deepEqual(await load(), { rules: ['youtube'], topics: [{ name: 'IA', words: ['chatgpt', 'claude'] }], keys: ['rules', 'topics'] });
});

test('pega reglas en Settings tras confirmarlo', async () => {
  await setRules([{ type: 'site', value: 'mio.test', action: 'never', group: '' }]);
  await board.run(async rule => {
    const { serializeRules } = await import('./rules-file.js');
    location.hash = '#settings';
    await new Promise(resolve => setTimeout(resolve, 400));
    const data = new DataTransfer();
    data.setData('text/plain', serializeRules({ rules: [rule], topics: [{ name: 'Linux', words: ['ubuntu'] }] }));
    document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, { type: 'site', value: 'chat.test', action: 'group', group: 'Chats' });
  await sleep(200);
  assert.equal(await textOf('rulesImportTitle'), 'Add 1 topic and 1 rule?');
  assert.equal((await savedRules()).length, 1);
  await click('rulesImportSubmit');
  await sleep(300);
  assert.deepEqual((await savedRules()).map(rule => rule.value), ['mio.test', 'chat.test']);
  assert.equal(await board.run(() => document.querySelectorAll('#rulesList .rule').length), 2);
  assert.deepEqual(await savedTopics(), [{ name: 'Linux', words: ['ubuntu'] }]);
  assert.equal(await board.run(() => document.querySelectorAll('#topicsList .rule').length), 1);
  assert.deepEqual(browser.errors, []);
});

test('cada acción del menú de un grupo se deshace desde su aviso', async () => {
  await open('a.test/Uno', 'b.test/Dos', 'c.test/Tres');
  await group('Números', 'Uno', 'Dos');
  await sleep(500);
  const initial = await state();
  const choose = async (...labels) => {
    await board.run(() => document.querySelector('.groups .more').click());
    for (const label of labels) {
      await board.run(text => [...document.querySelectorAll('#menu button')]
        .find(button => button.textContent.startsWith(text)).click(), label);
    }
    await sleep(600);
  };
  const undoFromToast = async () => {
    assert.equal(await textOf('toastAction'), 'Undo');
    await click('toastAction');
    await sleep(600);
  };
  const isKept = () => board.run(() => document.querySelector('.groups .kept') !== null);

  await choose('Keep this group');
  assert.equal(await isKept(), true);
  await undoFromToast();
  assert.equal(await isKept(), false);

  await choose('Keep this group');
  await choose('Let Organize');
  assert.equal(await isKept(), false);
  await undoFromToast();
  assert.equal(await isKept(), true);

  await choose('Ungroup');
  assert.deepEqual(await state(), { Uno: null, Dos: null, Tres: null });
  assert.equal(await textOf('toastText'), '2 tabs ungrouped.');
  await undoFromToast();
  assert.deepEqual(await state(), initial);
  assert.equal(await isKept(), true);

  await choose('Close group', 'Yes, close');
  assert.deepEqual(await state(), { Tres: null });
  await undoFromToast();
  await waitForTabs(3);
  assert.deepEqual(await state(), initial);
  await sleep(300);
  assert.equal(await isKept(), true);

  await choose('Rename');
  await board.run(() => { document.getElementById('nameInput').value = 'Otro'; });
  await click('nameSubmit');
  await sleep(600);
  assert.equal((await state()).Uno, 'Otro');
  await undoFromToast();
  assert.deepEqual(await state(), initial);

  // Queda la primera protección, hecha antes de que el grupo cambiara de id
  await click('undoBtn');
  await sleep(600);
  assert.equal(await isKept(), false);
  assert.equal(await send('canUndo'), false);

  // Un grupo sin nombre lo recibe al protegerlo, y deshacer quita las dos cosas
  await board.run(async () => {
    const [{ id }] = await chrome.tabGroups.query({});
    await chrome.tabGroups.update(id, { title: '' });
  });
  await sleep(500);
  await choose('Keep this group');
  await board.run(() => { document.getElementById('nameInput').value = 'Mío'; });
  await click('nameSubmit');
  await sleep(600);
  assert.equal((await state()).Uno, 'Mío');
  await undoFromToast();
  assert.equal((await state()).Uno, '');
  assert.equal(await isKept(), false);
  assert.deepEqual(browser.errors, []);
});

test('deja sueltas pestañas de varias ventanas y lo deshace de una vez', async () => {
  await open('a.test/Uno', 'b.test/Dos');
  await group('A', 'Uno');
  await board.run(async tabId => { await chrome.windows.create({ tabId }); }, (await idsOf('Dos'))[0]);
  await board.run(async tabId => {
    const { windowId } = await chrome.tabs.get(tabId);
    const groupId = await chrome.tabs.group({ tabIds: [tabId], createProperties: { windowId } });
    await chrome.tabGroups.update(groupId, { title: 'B' });
  }, (await idsOf('Dos'))[0]);
  const { ungrouped } = await send('ungroupTabs', { tabIds: await idsOf('Uno', 'Dos') });
  assert.equal(ungrouped, 2);
  assert.deepEqual(await state(), { Uno: null, Dos: null });
  await send('undo');
  assert.deepEqual(await state(), { Uno: 'A', Dos: 'B' });
});

test('el ancho de las tarjetas cambia de columna en columna y se recuerda', async () => {
  await open('a.test/Uno');
  await group('A', 'Uno');
  await sleep(500);
  const read = () => board.run(() => {
    const slider = document.querySelector('#cardWidth input');
    const columns = getComputedStyle(document.querySelector('.groups')).gridTemplateColumns.split(' ').length;
    return { columns, value: Number(slider.value), max: Number(slider.max), saved: Number(localStorage.getItem('cardWidth')) };
  });
  const { max } = await read();
  assert.ok(max > 1);
  for (let value = 1; value <= max; value++) {
    await board.run(position => {
      const slider = document.querySelector('#cardWidth input');
      slider.value = position;
      slider.dispatchEvent(new Event('input'));
    }, value);
    const now = await read();
    assert.deepEqual([now.columns, now.value], [max + 1 - value, value]);
  }
  const { saved } = await read();
  const other = await browser.openPage('board.html');
  const restored = await other.run(() => parseInt(document.getElementById('board').style.getPropertyValue('--card-width')));
  const otherId = await other.run(async () => (await chrome.tabs.getCurrent()).id);
  await board.run(id => chrome.tabs.remove(id), otherId);
  assert.equal(restored, saved);
  await board.run(() => localStorage.removeItem('cardWidth'));
});

test('los menús solo ofrecen lo que no se hace con un clic', async () => {
  await open('a.test/Uno', 'b.test/Dos', 'c.test/Fijada');
  await group('Números', 'Uno', 'Dos');
  await board.run(async tabId => {
    await chrome.tabs.update(tabId, { pinned: true });
    // Una página fijada que no admite reglas
    await chrome.tabs.create({ url: 'chrome://version', pinned: true, active: false });
  }, (await idsOf('Fijada'))[0]);
  await sleep(700);
  // Clic derecho; devuelve las opciones, o null si no se abre ningún menú
  const menuOf = (selector, text) => board.run((query, content) => {
    const menu = document.getElementById('menu');
    menu.hidePopover();
    [...document.querySelectorAll(query)].find(node => node.textContent.includes(content))
      .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 50, clientY: 50 }));
    return menu.matches(':popover-open') ? [...menu.querySelectorAll('button')].map(node => node.textContent) : null;
  }, selector, text);

  assert.deepEqual(await menuOf('.tab', 'Uno'), ['Move tab to group…', 'Send tab to Raindrop…', 'Copy tab to another profile…', 'Rule for a.test…']);
  assert.deepEqual(await menuOf('.tab', 'Fijada'), ['Rule for c.test…']);
  assert.equal(await menuOf('.tab[title*="chrome://version"]', ''), null);
  assert.deepEqual(await menuOf('.column-header', 'Números'), [
    'Rename group…', 'Keep this group as is', 'Send group to Raindrop…', 'Copy group to another profile…', 'Ungroup tabs', 'Close group (2 tabs)…'
  ]);
  await board.run(() => document.querySelector('.groups .column-header input').click());
  assert.deepEqual(await menuOf('.tab', 'Uno'), ['Move 2 tabs to group…', 'Send 2 tabs to Raindrop…', 'Copy 2 tabs to another profile…']);
  await board.run(async () => {
    document.getElementById('menu').hidePopover();
    document.getElementById('clearBtn').click();
    const [tab] = (await chrome.tabs.query({})).filter(item => item.url.startsWith('chrome://version'));
    await chrome.tabs.remove(tab.id);
  });
  assert.deepEqual(browser.errors, []);
});

test('el tablero distingue las pestañas dormidas y las que no se usan', async () => {
  await open('a.test/Vieja', 'b.test/Reciente');
  const [oldId, recentId] = await idsOf('Vieja', 'Reciente');
  const read = () => board.run(() => Object.fromEntries([...document.querySelectorAll('.tab')].map(row => [
    row.querySelector('.open').textContent,
    { sleeping: row.classList.contains('sleeping'), age: row.querySelector('.age')?.textContent ?? '', use: row.title.split('\n').at(-1) }
  ])));
  await board.run(id => {
    // El navegador no deja cambiar la fecha de uso: se simula al leer las ventanas
    const { getAll } = chrome.windows;
    window.restoreGetAll = () => { chrome.windows.getAll = getAll; };
    chrome.windows.getAll = async options => {
      const windows = await getAll.call(chrome.windows, options);
      for (const tab of windows.flatMap(item => item.tabs)) if (tab.id === id) tab.lastAccessed -= 12.1 * 86400000;
      return windows;
    };
  }, oldId);
  // Dormirla debe bastar para que el tablero se actualice
  await board.run(id => chrome.tabs.discard(id), recentId);
  await sleep(600);
  const shown = await read();
  await board.run(() => window.restoreGetAll());
  assert.deepEqual(shown.Vieja, { sleeping: false, age: '12d', use: 'Last used 12 days ago' });
  assert.deepEqual(shown.Reciente, { sleeping: true, age: '', use: 'Last used today · Sleeping' });
  assert.deepEqual(browser.errors, []);
});

// Raindrop simulado dentro del tablero: las pruebas no salen a internet
async function mockRaindrop({ existing = [], fail = null } = {}) {
  await board.run(async (links, failure) => {
    const calls = window.raindropCalls = [];
    window.raindropFail = failure;
    window.realFetch ??= window.fetch;
    const answer = (body, status = 200) => new Response(JSON.stringify(body), { status });
    window.fetch = async (url, options) => {
      const path = url.replace('https://api.raindrop.io/rest/v1/', '');
      const body = options.body && JSON.parse(options.body);
      calls.push({ path, body });
      if (options.headers.Authorization !== 'Bearer clave-buena') return answer({ result: false }, 401);
      if (path === window.raindropFail) return answer({ result: false }, 500);
      if (path === 'collections') {
        return answer({ items: [{ _id: 1, title: 'Música', access: { level: 4 } }, { _id: 2, title: 'Ajena', access: { level: 1 } }] });
      }
      if (path === 'collections/childrens') return answer({ items: [{ _id: 3, title: 'Salsa', parent: { $id: 1 } }] });
      if (path === 'collection') return answer({ item: { _id: 9, title: body.title } });
      if (path === 'import/url/exists') return answer({ result: links.length > 0, ids: links.map((link, index) => index) });
      if (path.startsWith('raindrop/')) return answer({ item: { collection: { $id: 1 }, ...links[path.split('/')[1]] } });
      if (path === 'raindrops') return answer({ items: body.items });
      return answer({}, 404);
    };
    await chrome.storage.local.set({ raindropToken: 'clave-buena' });
  }, existing, fail);
}
const restoreFetch = () => board.run(async () => {
  window.fetch = window.realFetch;
  document.getElementById('raindropDialog').close();
  await chrome.storage.local.remove('raindropToken');
});
const raindropCalls = path => board.run(name => window.raindropCalls.filter(call => call.path === name).map(call => call.body), path);
// Abre el menú del grupo y elige enviarlo
async function openRaindrop(groupId) {
  await sleep(500);
  await board.run(id => {
    document.querySelector(`.column[data-group-id="${id}"] .more`).click();
    [...document.querySelectorAll('#menu button')].find(item => item.textContent === 'Send group to Raindrop…').click();
  }, groupId);
  await sleep(400);
}

test('envía un grupo a una colección nueva de Raindrop, lo cierra y lo reabre', async () => {
  await mockRaindrop();
  try {
    await open('a.test/Uno', 'b.test/Dos', 'c.test/Tres');
    const groupId = await group('Cumbia', 'Uno', 'Dos');
    const initial = await state();
    await openRaindrop(groupId);
    assert.equal(await textOf('raindropTitle'), 'Send 2 tabs to Raindrop');
    assert.deepEqual(await board.run(() => [...document.querySelectorAll('#raindropCollection option')].map(node => node.textContent)),
      ['New collection', 'Unsorted', 'Música', '    Salsa']);
    await click('raindropSubmit');
    await sleep(600);
    assert.deepEqual(await raindropCalls('collection'), [{ title: 'Cumbia' }]);
    const [{ items }] = await raindropCalls('raindrops');
    assert.deepEqual(items.map(item => [item.title, item.link, item.collection.$id]),
      [['Uno', 'http://a.test/Uno', 9], ['Dos', 'http://b.test/Dos', 9]]);
    assert.deepEqual(await state(), { Tres: null });
    assert.equal(await textOf('toastText'), '2 tabs saved to Cumbia. 2 tabs closed.');
    await click('toastAction');
    await waitForTabs(3);
    assert.deepEqual(await state(), initial);
    assert.deepEqual(browser.errors, []);
  } finally {
    await restoreFetch();
  }
});

test('reutiliza la colección con el nombre del grupo y no repite enlaces', async () => {
  await mockRaindrop({ existing: [{ link: 'http://a.test/Uno' }, { link: 'http://b.test/Dos', collection: { $id: -99 } }] });
  try {
    await open('a.test/Uno', 'b.test/Dos');
    await openRaindrop(await group('salsa', 'Uno', 'Dos'));
    assert.equal(await board.run(() => document.getElementById('raindropCollection').value), '3');
    assert.equal(await textOf('raindropSkipText'), 'Don’t save again the tab that is already in Raindrop');
    await click('raindropClose');
    await click('raindropSubmit');
    await sleep(500);
    assert.deepEqual(await raindropCalls('collection'), []);
    // La que está en la papelera de Raindrop sí se guarda
    assert.deepEqual((await raindropCalls('raindrops'))[0].items.map(item => item.title), ['Dos']);
    assert.deepEqual(await state(), { Uno: 'salsa', Dos: 'salsa' });
    assert.equal(await textOf('toastText'), '1 tab saved to Salsa.');
    assert.deepEqual(browser.errors, []);
  } finally {
    await restoreFetch();
  }
});

test('si Raindrop falla no cierra nada, y al reintentar no crea otra colección', async () => {
  await mockRaindrop({ fail: 'raindrops' });
  try {
    await open('a.test/Uno', 'b.test/Dos');
    await openRaindrop(await group('Cumbia', 'Uno', 'Dos'));
    await click('raindropSubmit');
    await sleep(500);
    assert.match(await textOf('raindropSendStatus'), /No tabs were closed\.$/);
    assert.deepEqual(await state(), { Uno: 'Cumbia', Dos: 'Cumbia' });
    await board.run(() => { window.raindropFail = null; });
    await click('raindropSubmit');
    await sleep(600);
    assert.equal((await raindropCalls('collection')).length, 1);
    assert.deepEqual(await state(), {});
  } finally {
    await restoreFetch();
  }
});

test('más de 100 pestañas: tras un fallo a medias solo envía las que faltan', async () => {
  await mockRaindrop();
  try {
    const result = await board.run(async () => {
      const { getLinks, saveLinks } = await import('./raindrop.js');
      const tabs = Array.from({ length: 150 }, (_, index) => ({ url: `http://a.test/${index}`, title: `T${index}` }));
      const links = getLinks([...tabs, tabs[0], { url: 'chrome://settings/' }]);
      const progress = [];
      await saveLinks(links, 1, count => progress.push(count));
      const sent = window.raindropCalls.map(call => call.body.items.length);
      return { total: links.length, progress, sent, rest: getLinks(tabs, new Set(links.slice(0, 100).map(item => item.link))).length };
    });
    assert.deepEqual(result, { total: 150, progress: [100, 150], sent: [100, 50], rest: 50 });
  } finally {
    await restoreFetch();
  }
});

test('conecta Raindrop solo con una clave válida, y la clave no sale en las copias', async () => {
  await mockRaindrop();
  try {
    await board.run(async () => {
      await chrome.storage.local.remove('raindropToken');
      location.hash = '#settings?raindrop=1';
    });
    await sleep(300);
    const submit = async token => {
      await board.run(value => { document.getElementById('raindropToken').value = value; }, token);
      await click('raindropConnect');
      await sleep(300);
      return board.run(async () => (await chrome.storage.local.get('raindropToken')).raindropToken ?? null);
    };
    assert.equal(await submit('clave-mala'), null);
    assert.equal(await textOf('raindropStatus'), 'Raindrop didn’t accept this token. Copy it again.');
    assert.equal(await submit(' clave-buena '), 'clave-buena');
    assert.equal(await textOf('raindropStatus'), 'Connected in this profile.');
    const backup = await board.run(async () => {
      const { serializeRules } = await import('./rules-file.js');
      const { loadRules, loadTopics } = await import('./rules.js');
      return serializeRules({ rules: await loadRules(), topics: await loadTopics() })
        + JSON.stringify(await chrome.storage.sync.get());
    });
    assert.ok(!backup.includes('clave-buena'));
    await click('raindropDisconnect');
    await sleep(200);
    assert.equal(await board.run(() => document.getElementById('raindropSetup').hidden), false);
    assert.deepEqual(browser.errors, []);
  } finally {
    await restoreFetch();
  }
});

test('el popup recuerda si More quedó abierto o cerrado', async () => {
  // Abre el popup, dice cómo está More, lo pulsa si se pide y lo cierra
  const visit = async press => {
    const popup = await browser.openPage('popup.html');
    const open = await popup.run(() => document.getElementById('more').open);
    if (press) await popup.run(() => document.querySelector('#more summary').click());
    await sleep(200);
    const id = await popup.run(async () => (await chrome.tabs.getCurrent()).id);
    await board.run(tabId => chrome.tabs.remove(tabId), id);
    return open;
  };
  assert.equal(await visit(true), false);
  assert.equal(await visit(false), true);
  assert.equal(await visit(true), true);
  assert.equal(await visit(false), false);
  assert.deepEqual(browser.errors, []);
});

test('el navegador acepta el atajo propuesto', async () => {
  const shortcut = await board.run(async () =>
    (await chrome.commands.getAll()).find(command => command.name === 'organize-tabs-shortcut').shortcut);
  assert.notEqual(shortcut, '');
});
