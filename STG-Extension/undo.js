import { NO_GROUP } from './settings.js';

const undoKey = windowId => `undo-${windowId}`;

async function readWindow(windowId) {
  const tabs = await chrome.tabs.query({ windowId });
  const groups = await chrome.tabGroups.query({ windowId });
  return {
    windowId,
    tabs: tabs.filter(tab => !tab.pinned).map(({ id, groupId }) => ({ id, groupId })),
    groups: groups.map(({ id, title, color, collapsed }) => ({ id, title, color, collapsed }))
  };
}

// Se guarda en storage.session porque el service worker puede apagarse en cualquier momento.
// `movedTabIds`: pestañas que la acción cambia de ventana y que hay que devolver a la suya.
export async function saveSnapshot(windowIds, movedTabIds = []) {
  const ids = [...new Set([windowIds].flat())];
  const record = { windows: await Promise.all(ids.map(readWindow)), movedTabIds };
  await chrome.storage.session.set(Object.fromEntries(ids.map(id => [undoKey(id), record])));
}

export async function canUndo(windowId) {
  const key = undoKey(windowId);
  return Boolean((await chrome.storage.session.get(key))[key]);
}

// Coloca las pestañas del grupo en el orden indicado. El grupo debe estar al final de la ventana.
async function orderLastGroup(groupId, tabIds) {
  for (const tabId of tabIds) await chrome.tabs.move(tabId, { index: -1 });
  await chrome.tabs.group({ groupId, tabIds });
}

async function restoreWindow({ windowId, tabs, groups }, movedTabIds) {
  const readCurrent = async () => new Map(
    (await chrome.tabs.query({})).filter(tab => !tab.pinned).map(tab => [tab.id, tab])
  );
  let current = await readCurrent();
  // Las pestañas cerradas, fijadas o cambiadas de ventana a mano desde entonces no se tocan
  const saved = tabs.filter(({ id }) =>
    current.has(id) && (current.get(id).windowId === windowId || movedTabIds.includes(id)));

  const away = saved.filter(({ id }) => current.get(id).windowId !== windowId).map(({ id }) => id);
  if (away.length > 0) {
    await chrome.tabs.move(away, { windowId, index: -1 });
    current = await readCurrent();
  }

  const toUngroup = saved
    .filter(({ id, groupId }) => groupId === NO_GROUP && current.get(id).groupId !== NO_GROUP)
    .map(({ id }) => id);
  if (toUngroup.length > 0) await chrome.tabs.ungroup(toUngroup);

  // Bloques en el orden original: un grupo entero o una pestaña suelta
  const blocks = [];
  const blockByGroup = new Map();
  for (const tab of saved) {
    if (tab.groupId === NO_GROUP) {
      blocks.push({ tabIds: [tab.id] });
    } else if (blockByGroup.has(tab.groupId)) {
      blockByGroup.get(tab.groupId).tabIds.push(tab.id);
    } else {
      const block = { groupId: tab.groupId, tabIds: [tab.id] };
      blockByGroup.set(tab.groupId, block);
      blocks.push(block);
    }
  }

  // Mover cada bloque al final, en orden, deja la ventana como estaba
  for (const block of blocks) {
    if (block.groupId === undefined) {
      await chrome.tabs.move(block.tabIds, { index: -1 });
      continue;
    }
    const exists = (await chrome.tabGroups.query({ windowId })).some(group => group.id === block.groupId);
    const groupId = await chrome.tabs.group(
      exists
        ? { groupId: block.groupId, tabIds: block.tabIds }
        : { tabIds: block.tabIds, createProperties: { windowId } }
    );
    await chrome.tabGroups.move(groupId, { index: -1 });
    const now = (await chrome.tabs.query({ windowId, groupId })).map(tab => tab.id);
    if (now.join() !== block.tabIds.join()) await orderLastGroup(groupId, block.tabIds);
    const original = groups.find(group => group.id === block.groupId);
    if (original) {
      const { title, color, collapsed } = original;
      await chrome.tabGroups.update(groupId, { title, color, collapsed });
    }
  }
}

export async function undoLastChange(windowId) {
  const key = undoKey(windowId);
  const record = (await chrome.storage.session.get(key))[key];
  if (!record) return { undone: false };

  const openWindows = new Set((await chrome.windows.getAll()).map(window => window.id));
  for (const snapshot of record.windows) {
    if (openWindows.has(snapshot.windowId)) await restoreWindow(snapshot, record.movedTabIds);
  }
  await chrome.storage.session.remove(record.windows.map(snapshot => undoKey(snapshot.windowId)));
  return { undone: true };
}
